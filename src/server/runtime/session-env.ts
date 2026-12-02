// Which account a lane's session bills. By default the Claude Code login, the same as
// your own terminal sessions: credentials exported in the shell are not passed on.

const CREDENTIAL_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];

export type SessionEnv = Record<string, string | undefined>;

export function sessionEnv(base: SessionEnv, useApiKey: boolean): SessionEnv {
  const env: SessionEnv = { ...base, CLAUDE_AGENT_SDK_CLIENT_APP: 'factree' };
  if (!useApiKey) for (const name of CREDENTIAL_VARS) delete env[name];
  return env;
}
