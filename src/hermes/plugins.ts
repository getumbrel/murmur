import { rpc } from './gateway'
import { JsonRpcGatewayError } from './vendor/json-rpc-channel'

/**
 * Switches a plugin on or off for an agent, the way Hermes's own switch does.
 * Hermes refuses a switch when its plugin settings changed between its reading
 * and writing them ("…changed since this selection was read; retry."), as they
 * can just after a config write. The switch means the same either way, so a
 * refusal gets one more try.
 */
export async function togglePlugin(profile: string, key: string, enable: boolean) {
  const params = { action: 'toggle', key, enable, profile }
  try {
    return await rpc('plugins.manage', params)
  } catch (error) {
    if (!(error instanceof JsonRpcGatewayError && error.code === 5026)) throw error
    return rpc('plugins.manage', params)
  }
}
