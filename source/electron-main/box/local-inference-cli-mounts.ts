export const LOCAL_DOCKER_CLAUDE_BIN = "/usr/local/bin/claude";

export function localClaudeCliDockerArgs(
  executablePath: string | null,
  resolveRealpath: (path: string) => string,
): { readonly mounts: readonly string[]; readonly env: readonly string[] } {
  if (executablePath == null || executablePath.length === 0) return { mounts: [], env: [] };
  const real = resolveRealpath(executablePath);
  return {
    mounts: ["--mount", `type=bind,src=${real},dst=${LOCAL_DOCKER_CLAUDE_BIN},readonly`],
    env: ["--env", `CLAUDE_CODE_PATH=${LOCAL_DOCKER_CLAUDE_BIN}`],
  };
}
