// Electron's executable behaves as plain Node only when this flag is set. The desktop
// flavor runs the service on Electron's Node, so every Node child started with a
// hand-built environment must carry the flag or it would open another desktop window.
export function nodeChildEnvironment(versions: NodeJS.ProcessVersions = process.versions): Record<string, string> {
  return versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {};
}
