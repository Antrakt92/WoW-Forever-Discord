import { WorkerEntrypoint } from 'cloudflare:workers'
import { editorialRequest } from './worker.mjs'

export { default, NewsStore } from './worker.mjs'

// Only service bindings selecting this named entrypoint can reach paid operations.
// Public HTTP requests always use the RSS-only default export.
export class NewsEditor extends WorkerEntrypoint {
  fetch(request) {
    return editorialRequest(request, this.env)
  }
}
