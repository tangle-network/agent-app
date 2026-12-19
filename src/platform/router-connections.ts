/** Use a signed-in user's Router management bearer on the server. The upstream
 * provider key is write-only. Only the fields needed for selection cross to UI. */
export interface RouterKeyConnection {
  id: string
  provider: string
  displayName: string
  /** The models this key may serve; empty when it serves every model of its provider. */
  models: string[]
  createdAt: string
  disabled: boolean
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function routerConnectionBaseUrl(routerV1: string, id: string) {
  if (!uuid.test(id)) throw new Error('Invalid Router connection ID.')
  const base = new URL(routerV1)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) throw new Error('Invalid Router origin.')
  return base.href.replace(/\/+$/, '') + '/byok/' + id
}

interface RouterRecord {
  id: string; name?: string | null; label?: string; provider: string
  disabled: boolean; base_url?: string | null; allowed_models?: string[] | null; created_at: string
}

function publicRecord(row: RouterRecord): RouterKeyConnection {
  return { id: row.id, provider: row.provider, displayName: row.name || row.label || row.provider,
    disabled: row.disabled, createdAt: row.created_at, models: row.allowed_models ?? [] }
}

export function createRouterConnections(options: { baseUrl: string; bearer: string; fetch?: typeof fetch; signal?: AbortSignal }) {
  const endpoint = new URL(options.baseUrl)
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.hash || endpoint.search) throw new Error('Invalid Router origin.')
  const base = endpoint.href.replace(/\/+$/, '') + '/byok'
  async function request(url: string, method: string, body?: Record<string, unknown>) {
    const response = await (options.fetch ?? fetch)(url, { method, redirect: 'manual', signal: options.signal,
      headers: { authorization: 'Bearer ' + options.bearer, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }) })
    if (!response.ok) throw new Error('Router connection request failed (HTTP ' + response.status + ').')
    return response
  }
  return {
    async list(): Promise<RouterKeyConnection[]> {
      const result: RouterKeyConnection[] = []
      let offset = 0
      for (;;) {
        const response = await request(base + '?limit=100&offset=' + offset, 'GET')
        const page = await response.json() as { data: RouterRecord[]; total_count: number }
        offset += page.data.length
        result.push(...page.data.filter(record => !record.base_url).map(publicRecord))
        if (!page.data.length || offset >= page.total_count) return result
      }
    },
    /** `models` limits the key to those IDs; omitted or null, the key serves every model of its provider. A provider
     *  API key authorizes its whole catalog, so limit it only when the person asks to. */
    async connect(input: { provider: string; key: string; name: string; models?: string[] | null }) {
      const response = await request(base + '/explicit', 'POST', { provider: input.provider, key: input.key, name: input.name, explicit_only: true, allowed_models: input.models ?? null })
      return publicRecord(((await response.json()) as { data: RouterRecord }).data)
    },
    /** Replace the models a saved key may serve; null lets it serve every model of its provider. */
    async setModels(id: string, models: string[] | null) {
      const response = await request(routerConnectionBaseUrl(endpoint.href, id), 'PATCH', { allowed_models: models })
      return publicRecord(((await response.json()) as { data: RouterRecord }).data)
    },
    async get(id: string) {
      const response = await request(routerConnectionBaseUrl(endpoint.href, id), 'GET')
      const {data} = (await response.json()) as { data: RouterRecord }
      if (data.base_url) throw new Error('This connection requires a private endpoint.')
      return publicRecord(data)
    },
    async revoke(id: string) { await request(routerConnectionBaseUrl(endpoint.href, id), 'DELETE') },
  }
}
