let opening: Promise<IDBDatabase> | undefined
/** Additive upgrades preserve the original reliable work and draft stores. */
export function openWorkspaceDatabase(): Promise<IDBDatabase> {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('xunjie-reliable-works-v1', 12)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains('workspaces')) db.createObjectStore('workspaces', { keyPath: 'key' })
        if (!db.objectStoreNames.contains('candidates')) db.createObjectStore('candidates', { keyPath: 'id' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'key' })
        if (!db.objectStoreNames.contains('draftCandidates')) db.createObjectStore('draftCandidates', { keyPath: 'id' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('actions')) db.createObjectStore('actions', { keyPath: 'key' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('workOperations')) db.createObjectStore('workOperations', { keyPath: ['workspace', 'scope', 'operationId'] })
        // v5: the browser execution ledger. Commands and their pending facts commit together;
        // stop requests, result bytes and service synchronisation are separate durable partitions.
        if (!db.objectStoreNames.contains('executionCommands')) db.createObjectStore('executionCommands', { keyPath: 'key' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('executionPending')) db.createObjectStore('executionPending', { keyPath: ['scope', 'requestId', 'seq'] })
        if (!db.objectStoreNames.contains('executionStops')) db.createObjectStore('executionStops', { keyPath: ['scope', 'stopId'] }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('executionResults')) db.createObjectStore('executionResults', { keyPath: ['scope', 'executionRef'] })
        if (!db.objectStoreNames.contains('executionSync')) db.createObjectStore('executionSync', { keyPath: ['scope', 'requestId'] })
        if (!db.objectStoreNames.contains('nativeSessionJournal')) db.createObjectStore('nativeSessionJournal', { keyPath: 'scope' })
        if (!db.objectStoreNames.contains('nativeSessionRequests')) db.createObjectStore('nativeSessionRequests', { keyPath: 'key' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('studentResponses')) db.createObjectStore('studentResponses', { keyPath: 'key' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('agentControls')) db.createObjectStore('agentControls', { keyPath: 'key' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('pdfMaterials')) db.createObjectStore('pdfMaterials', { keyPath: 'key' }).createIndex('scope', 'scope')
        // v11: personal text notes keep their immutable save/update/remove requests beside the other reliable work.
        if (!db.objectStoreNames.contains('personalMaterials')) db.createObjectStore('personalMaterials', { keyPath: 'key' }).createIndex('scope', 'scope')
        if (!db.objectStoreNames.contains('agentImages')) db.createObjectStore('agentImages', { keyPath: 'key' })
      }
      request.onsuccess = () => {
        const db = request.result
        db.onversionchange = () => { db.close(); opening = undefined }
        resolve(db)
      }
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error('浏览器存储升级被其他页面阻止。'))
    })
    opening.catch(() => { opening = undefined })
  }
  return opening
}
