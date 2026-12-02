import {afterEach,describe,expect,it,vi} from 'vitest'
import {createMaterialCache,cacheableMaterial} from './materials'
import type {ActiveEnvironment,CachedResource,PreparationRecord,PreparationStore} from './store'
import {sha256} from './device'
import type {LearningActivity} from '@xunjie/contracts/learning-data'
import type {CourseActivityBinding} from '@xunjie/contracts/courses'
afterEach(()=>{vi.unstubAllGlobals()})
const bytes=(value:string)=>new TextEncoder().encode(value)
async function fixture(text='先核对观察，再讨论解释。'){
  const store=new Map<string,CachedResource>()
  const memory:PreparationStore={read:async()=>undefined,write:async()=>{},list:async()=>[],readCheck:async()=>undefined,writeCheck:async()=>{},
    readResource:async id=>store.get(id),writeResource:async r=>{store.set(r.sha256,r)},dropResource:async id=>{store.delete(id)},
    readEnvironment:async()=>undefined,activate:async(_r:PreparationRecord,_e:ActiveEnvironment)=>{}}
  const material={materialId:crypto.randomUUID(),title:'阅读材料',mediaType:'text/plain',sha256:await sha256(bytes(text)),byteLength:bytes(text).length}
  const course={releaseId:crypto.randomUUID(),materials:[material]} as unknown as CourseActivityBinding
  const activity={activityId:crypto.randomUUID(),identity:{environmentId:crypto.randomUUID(),spaceId:crypto.randomUUID(),
    principalId:crypto.randomUUID()},course} as unknown as LearningActivity
  const fetch=vi.fn(async()=>new Response(JSON.stringify({...material,contentBase64:Buffer.from(bytes(text)).toString('base64')})))
  vi.stubGlobal('fetch',fetch)
  return {store,memory,course,activity,material,fetch,text}
}
describe('fixed course text material cache',()=>{
  it('reads a declared material once, then serves the same verified bytes without the service',async()=>{
    const f=await fixture('\uFEFF# 阅读材料\r\n先核对观察，再讨论解释。'),cache=createMaterialCache({store:f.memory})
    expect(await cache.text(f.activity,f.course,'school','ns',f.material)).toBe(f.text)
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect(await cache.text(f.activity,f.course,'school','ns',f.material)).toBe(f.text)
    expect(f.fetch).toHaveBeenCalledTimes(1)
    expect([...f.store.values()].every(r=>r.sha256===f.material.sha256)).toBe(true)
  })
  it('re-downloads instead of serving a corrupted or truncated cache entry',async()=>{
    const f=await fixture(),cache=createMaterialCache({store:f.memory})
    await cache.text(f.activity,f.course,'school','ns',f.material)
    const cached=f.store.get(f.material.sha256)!
    cached.bytes=cached.bytes.slice();cached.bytes[0]^=1
    expect(await cache.text(f.activity,f.course,'school','ns',f.material)).toBe(f.text)
    expect(f.fetch).toHaveBeenCalledTimes(2)
    expect(await cache.text(f.activity,f.course,'school','ns',f.material)).toBe(f.text)
    expect(f.fetch).toHaveBeenCalledTimes(2)
  })
  it('refuses an answer that describes a different material than the release declared',async()=>{
    const f=await fixture(),cache=createMaterialCache({store:f.memory})
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({...f.material,materialId:crypto.randomUUID(),
      contentBase64:Buffer.from(bytes('另一份材料')).toString('base64')}))))
    await expect(cache.text(f.activity,f.course,'school','ns',f.material)).rejects.toThrow()
    expect(f.store.size).toBe(0)
  })
  it('does not cache an answer whose bytes do not match the declared digest',async()=>{
    const f=await fixture(),cache=createMaterialCache({store:f.memory})
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify({...f.material,
      contentBase64:Buffer.from(bytes('被替换的正文')).toString('base64')}))))
    await expect(cache.text(f.activity,f.course,'school','ns',f.material)).rejects.toThrow('material-corrupt')
    expect(f.store.size).toBe(0)
  })
  it('treats only student-visible text as locally readable',()=>{
    expect(cacheableMaterial('text/plain')).toBe(true)
    expect(cacheableMaterial('application/json')).toBe(true)
    expect(cacheableMaterial('application/pdf')).toBe(false)
    expect(cacheableMaterial('application/wasm')).toBe(false)
  })
  it('caches an Office original and reuses its bytes when a later release changes the material id',async()=>{
    const f=await fixture('%PDF original'),cache=createMaterialCache({store:f.memory})
    const original={...f.material,mediaType:'application/octet-stream'} as CourseActivityBinding['materials'][number]
    const first={...f.course,materials:[original]} as CourseActivityBinding
    const fetch=vi.fn(async()=>new Response(JSON.stringify({...original,
      contentBase64:Buffer.from(bytes('%PDF original')).toString('base64')})))
    vi.stubGlobal('fetch',fetch)
    const blob=await cache.blob(f.activity.identity,first,'school','ns',original)
    expect(blob.type).toBe('application/octet-stream')
    expect(await blob.text()).toBe('%PDF original')
    expect(fetch).toHaveBeenCalledOnce()

    const reused={...original,materialId:crypto.randomUUID()}
    const nextRelease={...f.course,releaseId:crypto.randomUUID(),materials:[reused]} as CourseActivityBinding
    expect(await (await cache.blob(f.activity.identity,nextRelease,'school','ns',reused)).text()).toBe('%PDF original')
    expect(fetch).toHaveBeenCalledOnce()
  })
  it('assembles and verifies a chunked original before storing it locally',async()=>{
    const f=await fixture('chunked material'),material={...f.material,chunked:true as const}
    const course={...f.course,materials:[material]} as CourseActivityBinding
    const source=bytes(f.text)
    vi.stubGlobal('fetch',vi.fn(async(input:string|URL|Request)=>{
      const offset=Number(String(input).match(/parts\/(\d+)$/)?.[1])
      const part=source.slice(offset,offset+5)
      return new Response(JSON.stringify({offset,contentBase64:Buffer.from(part).toString('base64')}))
    }))
    const cache=createMaterialCache({store:f.memory})
    expect(await (await cache.blob(f.activity.identity,course,'school','ns',material)).text()).toBe(f.text)
    expect([...f.store.keys()]).toEqual([material.sha256])
  })
  it('serves a verified local original without entering the network download path',async()=>{
    const f=await fixture('offline original')
    const cache=createMaterialCache({store:f.memory})
    const fetch=vi.fn(async()=>new Response(JSON.stringify({...f.material,contentBase64:Buffer.from(f.text).toString('base64')})))
    vi.stubGlobal('fetch',fetch)
    await cache.blob(f.activity.identity,f.course,'school','ns',f.material)
    expect(fetch).toHaveBeenCalledOnce()
    const offline=await cache.cachedBlob(f.material)
    expect(await offline?.text()).toBe(f.text)
    expect(fetch).toHaveBeenCalledOnce()
  })
})
