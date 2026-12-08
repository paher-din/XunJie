import { componentBundleSchema, componentRuntimeResourceContentSchema, componentPreparationReportSchema,
  runtimeAdapter, type PreparationReasonCode } from '@xunjie/contracts/components'
import { learningRequest } from '../product/learningTransport'
import { decodeBase64, detectDevice, fingerprint, hostVersion, missingFeatures, sha256 } from './device'
import { preparationStore, withPreparationLock, type PreparationRecord, type PreparationStore } from './store'
import type { PreparationTarget, PreparationSnapshot } from './preparation'
import { selfCheckIcarus,icarusProfile,supportsIcarus } from '../tool-execution/icarus-runtime'

function manifestOf(target: PreparationTarget) {
  const manifest = target.binding.definition.manifest
  const runtime = runtimeAdapter(manifest)
  if ((manifest.formatVersion !== 3 && manifest.formatVersion !== 4)
    || !runtime || !manifest.environment || !manifest.budget || !manifest.selfTest || !('fixture' in manifest.selfTest))
    throw new Error('unsupported-version')
  return {
    componentId: manifest.componentId,
    version: manifest.version,
    entry: manifest.entry,
    requiredCapabilities: manifest.requiredCapabilities,
    runtime,
    environment: manifest.environment,
    budget: {
      ...manifest.budget,
      preparationTimeoutMs: manifest.budget.preparationTimeoutMs,
    },
    selfTest: manifest.selfTest,
  }
}
export function runtimeScope(target: PreparationTarget) {
  const m=manifestOf(target)
  return JSON.stringify([target.namespace,target.activity.identity,m.componentId,m.version,target.binding.definition.digest,target.binding.configuration])
}
const snapshot=(r:PreparationRecord):PreparationSnapshot=>({...r, verification:r.status==='ready'?'verified':'unverified'})
async function withinDeadline<T>(task:Promise<T>, deadline:number):Promise<T> {
  let timer:ReturnType<typeof setTimeout>|undefined
  try { return await Promise.race([task,new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new Error('preparation-timeout')),Math.max(0,deadline-Date.now()))
  })]) } finally {clearTimeout(timer)}
}
const route=(target:PreparationTarget,suffix='')=>`releases/${target.activity.course!.releaseId}/components/${target.binding.key}${suffix}`
export function createRuntimePreparation(options: {store?:PreparationStore; check?:typeof selfCheckIcarus}={}) {
  const store=options.store??preparationStore, check=options.check??selfCheckIcarus
  async function bytes(target:PreparationTarget) {
    const m=manifestOf(target), result:Record<string,Uint8Array>={}
    for(const ref of m.runtime.resources) {
      const saved=await store.readResource(ref.sha256)
      if(!saved || saved.bytes.length!==ref.byteLength || await sha256(saved.bytes)!==ref.sha256) throw new Error('resource-corrupt')
      result[ref.path]=saved.bytes
    }
    return result
  }
  async function cachedState(target:PreparationTarget) {
    const m=manifestOf(target), refs=[{...m.entry,path:'$entry'},...m.runtime.resources]
    let cacheHit=true,resourceBytes=0
    for(const ref of refs) {
      const cached=await store.readResource(ref.sha256)
      if(!cached || cached.bytes.length!==ref.byteLength || await sha256(cached.bytes)!==ref.sha256) {cacheHit=false;break}
      resourceBytes+=cached.bytes.length
    }
    return {cacheHit,resourceBytes}
  }
  async function submitReport(target:PreparationTarget, record:PreparationRecord, write:(r:PreparationRecord)=>Promise<void>) {
    const m=manifestOf(target)
    const report=componentPreparationReportSchema.parse({formatVersion:1,componentId:m.componentId,version:m.version,
      definitionDigest:target.binding.definition.digest,preparationProtocolVersion:2,selfTestVersion:m.selfTest.selfTestVersion,hostVersion,device:record.device,
      status:record.status,reason:record.reason,stage:record.stage,capabilities:record.capabilities,durationMs:record.durationMs,
      resourceBytes:record.resourceBytes,cacheHit:record.cacheHit,preview:target.activity.purpose==='preview'})
    // Keep an unacknowledged immutable submission; a new observation never changes its bytes.
    if(!record.reportPayload || record.reportSubmitted) {
      record.reportPayload=report;record.reportId=crypto.randomUUID();record.reportRequestId=crypto.randomUUID();record.reportSubmitted=false
    }
    await write(record)
    const submission={reportId:record.reportId,requestId:record.reportRequestId,report:record.reportPayload}
    // Reporting is independent of activation. A stalled service must not delay a verified local run.
    void learningRequest(target.activity,target.spaceKey,target.namespace,route(target,'/preparation-report'),submission)
      .then(()=>withPreparationLock(runtimeScope(target),async()=>{
        const current=await store.read(record.preparationId)
        if(current?.reportRequestId===submission.requestId)await store.write({...current,reportSubmitted:true})
      })).catch(()=>{ /* The original immutable report remains pending. */ })
  }
  async function prepare(target:PreparationTarget, requestId:string) {
    return withPreparationLock(runtimeScope(target),async()=>{
      const m=manifestOf(target), scopeKey=runtimeScope(target), device=detectDevice(), deviceFingerprint=await fingerprint(device)
      const requestDigest=await fingerprint({scopeKey,deviceFingerprint,environment:m.environment,selfTest:m.selfTest})
      const saved=(await store.list(scopeKey)).find(r=>r.requestDigest===requestDigest)
      const wasReady=saved?.status==='ready'
      const now=new Date().toISOString()
      const record:PreparationRecord=saved??{preparationId:crypto.randomUUID(),scopeKey,requestId,requestDigest,componentId:m.componentId,
        version:m.version,definitionDigest:target.binding.definition.digest,configurationDigest:await fingerprint(target.binding.configuration),
        selfTestVersion:m.selfTest.selfTestVersion,stage:'identity',status:'preparing',reason:'none',device,deviceFingerprint,
        environmentId:null,checks:[],capabilities:[],cachedDependencies:[],cacheHit:false,resourceBytes:0,durationMs:0,
        reportId:null,reportRequestId:null,reportSubmitted:false,diagnostics:[],createdAt:now,updatedAt:now}
      const start=Date.now()
      const deadline=start+m.budget.preparationTimeoutMs
      const write=async(r:PreparationRecord)=>{r.updatedAt=new Date().toISOString();await store.write(structuredClone(r))}
      const commit=()=>write(record)
      // A duplicate prepare must not transiently downgrade the record the active environment already points to.
      // The format-2 preparation module uses the same warm path: reuse a verified identity after checking cached bytes.
      const active=await store.readEnvironment(scopeKey)
      const activeRecord=active?await store.read(active.preparationId):undefined
      if(active && activeRecord && active.definitionDigest===target.binding.definition.digest
        && active.preparationId===activeRecord.preparationId && active.environmentId===activeRecord.environmentId
        && activeRecord.scopeKey===scopeKey && activeRecord.requestDigest===requestDigest
        && activeRecord.definitionDigest===target.binding.definition.digest && activeRecord.componentId===m.componentId
        && activeRecord.version===m.version && activeRecord.status==='ready' && activeRecord.stage==='activate'
        && activeRecord.deviceFingerprint===deviceFingerprint) {
        let cacheHit=false,resourceBytes=0
        try {({cacheHit,resourceBytes}=await cachedState(target))}catch{cacheHit=false}
        if(cacheHit) {
          const warm=structuredClone(activeRecord)
          warm.cacheHit=cacheHit;warm.resourceBytes=resourceBytes
          try {await submitReport(target,warm,write);return snapshot(warm)}
          catch {return snapshot(activeRecord)}
        }
      }
      await commit()
      try {
        record.stage='detect'; await commit()
        if(m.runtime.adapterId!==icarusProfile.adapterId || m.runtime.adapterVersion!==icarusProfile.adapterVersion
          || !supportsIcarus(m.runtime.bundleIdentity) || m.runtime.operations.some(operation=>
            !(icarusProfile.operationIds as readonly string[]).includes(operation.operationId)
            || operation.budgets.memoryMiB!==icarusProfile.memoryMiB))throw new Error('unsupported-version')
        if(missingFeatures(device,m.environment.requiredFeatures as Parameters<typeof missingFeatures>[1]).length) throw new Error('device-feature-missing')
        record.stage='fetch';record.status='preparing';await commit()
        let cacheHit=true, resourceBytes=0
        const refs=[{...m.entry,path:'$entry'},...m.runtime.resources]
        for(const ref of refs) {
          if(Date.now()-start>m.budget.preparationTimeoutMs) throw new Error('preparation-timeout')
          let cached=await store.readResource(ref.sha256)
          if(!cached || cached.bytes.length!==ref.byteLength || await sha256(cached.bytes)!==ref.sha256) {
            cacheHit=false
            const response=await withinDeadline(learningRequest(target.activity,target.spaceKey,target.namespace,
              route(target,ref.path==='$entry'?'':`/resources/${ref.path}`)),deadline)
            const payload=ref.path==='$entry'?componentBundleSchema.parse(response):componentRuntimeResourceContentSchema.parse(response)
            if('definition' in payload && payload.definition.digest!==target.binding.definition.digest) throw new Error('resource-corrupt')
            if('path' in payload && (payload.path!==ref.path || payload.resourceId!==ref.resourceId || payload.sha256!==ref.sha256
              || payload.byteLength!==ref.byteLength || payload.mediaType!==ref.mediaType))throw new Error('resource-corrupt')
            const content=decodeBase64(payload.contentBase64)
            if(content.length!==ref.byteLength || await sha256(content)!==ref.sha256) throw new Error('resource-corrupt')
            cached={sha256:ref.sha256,byteLength:content.length,bytes:content,mediaType:ref.mediaType,storedAt:now}
            await store.writeResource(cached)
          }
          resourceBytes+=cached.bytes.length
        }
        record.cacheHit=cacheHit;record.resourceBytes=resourceBytes
        if(!wasReady || !cacheHit) {
          record.stage='self-test';await commit()
          const remaining=deadline-Date.now()
          if(remaining<=0)throw new Error('preparation-timeout')
          await withinDeadline(check(m.runtime.bundleIdentity,await bytes(target),m.selfTest.fixture,
            Math.min(m.selfTest.timeoutMs,remaining)),deadline)
        }
        if(Date.now()>deadline)throw new Error('preparation-timeout')
        record.status='ready';record.reason='none';record.stage='activate';record.environmentId=record.environmentId??crypto.randomUUID()
        record.durationMs=Date.now()-start
        record.capabilities=m.requiredCapabilities.map(capability=>({capability,availability:'available',reason:'none',verification:'verified'}))
        await store.activate(record,{scopeKey,environmentId:record.environmentId,preparationId:record.preparationId,componentId:m.componentId,
          version:m.version,definitionDigest:target.binding.definition.digest,activatedAt:new Date().toISOString()})
        await submitReport(target,record,write)
      } catch(error) {
        const message=error instanceof Error?error.message:String(error)
        const reason:PreparationReasonCode=message==='preparation-timeout'?'self-test-interrupted':message==='resource-corrupt'?'resource-corrupt':message==='unsupported-version'?'protocol-unsupported':
          message==='device-feature-missing'?'device-feature-missing':/quota|storage/i.test(message)?'storage-unavailable':
          record.stage==='self-test'?'self-test-failed':'resource-missing'
        record.status='repairable';record.reason=reason;record.durationMs=Date.now()-start
        record.diagnostics=[...record.diagnostics,{at:now,stage:record.stage,reason,detail:message}].slice(-20)
        await commit()
      }
      return snapshot(record)
    })
  }
  async function resources(target:PreparationTarget) {
    const active=await store.readEnvironment(runtimeScope(target))
    if(!active || active.definitionDigest!==target.binding.definition.digest) throw new Error('capability-unavailable')
    const record=await store.read(active.preparationId)
    if(!record || record.status!=='ready' || record.deviceFingerprint!==await fingerprint(detectDevice())) throw new Error('capability-unavailable')
    return bytes(target)
  }
  async function entry(target:PreparationTarget) {
    const ref=manifestOf(target).entry, saved=await store.readResource(ref.sha256)
    if(!saved || await sha256(saved.bytes)!==ref.sha256) throw new Error('resource-corrupt')
    return new TextDecoder('utf-8',{fatal:true}).decode(saved.bytes)
  }
  return {prepare,resources,entry}
}
export const runtimePreparation=createRuntimePreparation()
