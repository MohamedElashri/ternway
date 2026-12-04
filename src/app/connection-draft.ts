import { folderPath } from "./connection-folders.ts";
/** Build the existing save_server contract without copying secrets into UI state. */
export function connectionDraft(data: Pick<FormData, "get">, id?: string): Record<string, unknown> {
  const text = (key: string) => String(data.get(key) ?? "");
  const authMethod = text("authMethod") || "password";
  const linked = authMethod === "openSsh";
  const host = text(linked ? "openSshAlias" : "host").trim();
  const username = linked ? "" : text("username").trim();
  const folderInheritance = {
    username: !linked && authMethod !== "sshAgent" && data.get("inheritUsername") === "on",
    identity: authMethod === "sshAgent" && data.get("inheritIdentity") === "on",
    bastion: !linked && data.get("inheritBastion") === "on",
    appearance: data.get("inheritAppearance") === "on",
  };
  const port = linked ? 22 : text("port").trim() ? Number(text("port")) : 22;
  if (linked && (!host || host.startsWith("-") || /\s|[\u0000-\u001f\u007f]/u.test(host))) throw new Error("Enter a single OpenSSH host alias without options or whitespace.");
  if (!host || (!username && !folderInheritance.username && authMethod !== "sshAgent" && !linked)) throw new Error("Enter a host and username.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Enter a port between 1 and 65535.");
  if (authMethod !== "password" && authMethod !== "privateKey" && authMethod !== "sshAgent" && !linked) throw new Error("Choose a supported authentication method.");
  const identityId = text("identityId").trim();
  if (authMethod === "sshAgent" && !identityId && !folderInheritance.identity) throw new Error("Choose an SSH agent identity in Settings first.");
  const provider = text("passwordProvider") === "ask" ? "local" : text("passwordProvider");
  if (authMethod === "password" && provider && provider !== "local") {
    if (!["onePassword", "bitwarden"].includes(provider) || !text("passwordReference").trim()) throw new Error("Choose a password provider and enter its reference.");
    if (text("password")) throw new Error("Leave the saved password empty when using an external provider.");
  }
  const keyPath = text("customKeyPath").trim() || text("keyPath").trim();
  if (authMethod === "privateKey" && !keyPath) throw new Error("Choose a private key or enter its path.");
  const draft: Record<string, unknown> = {
    passwordReference: authMethod === "password" && provider && provider !== "local" ? { provider, reference: text("passwordReference").trim() } : undefined,
    identityId: authMethod === "sshAgent" ? identityId || undefined : undefined,
    id, name: text("name").trim() || host, host, username, port, authMethod,
    keyPath: authMethod === "privateKey" ? keyPath : undefined,
    openSsh: linked ? {
      alias: host, configPath: text("openSshConfigPath").trim() || undefined, shareConnection: text("openSshSharing") !== "config",
      ...(text("openSshIdentityPath").trim() ? { identityPath: text("openSshIdentityPath").trim() } : {}),
      ...(text("openSshCertificatePath").trim() ? { certificatePath: text("openSshCertificatePath").trim() } : {}),
      ...(text("openSshForwardAgent") === "yes" ? { forwardAgent: true } : text("openSshForwardAgent") === "no" ? { forwardAgent: false } : {}),
    } : undefined,
    jumpHostId: linked ? undefined : text("jumpHostId").trim() || undefined,
    groupName: folderPath(text("groupName")) || undefined,
    tags: [...new Set(text("tags").split(",").map(tag => tag.trim()).filter(Boolean))],
    notes: text("notes"), favorite: data.get("favorite") === "on",
  };
  if (Object.values(folderInheritance).some(Boolean)) draft.folderInheritance = folderInheritance;
  if (data.get("appearanceLabel") != null || data.get("appearanceAccent") != null) {
    draft.appearance = { label: text("appearanceLabel").trim() || null, accent: text("appearanceAccent") || null };
  }
  for (const key of ["password", "keyPassphrase", "sudoPassword"]) {
    if (key === "password" && draft.passwordReference) continue;
    if (linked || (authMethod === "sshAgent" && key !== "sudoPassword")) continue;
    if (!id || text(key)) draft[key] = text(key);
  }
  return draft;
}
