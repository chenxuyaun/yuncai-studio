/** 账号：登录态、登录/找回/重置、退出。 */
import { invoke, inTauri } from "./api-base";

// ── 账号 ─────────────────────────────────────────────────────────────

export interface AccountState {
  configured: boolean;
  origin: "env" | "credential" | "none";
}

export async function accountState(): Promise<AccountState | null> {
  if (!inTauri) return { configured: true, origin: "credential" };
  return invoke<AccountState>("account_state");
}

export async function authAuthenticate(
  mode: "login" | "register",
  email: string,
  password: string,
): Promise<{ email: string } | null> {
  if (!inTauri) return { email };
  return invoke<{ email: string }>("auth_authenticate", { mode, email, password });
}

export async function authForgot(email: string): Promise<void> {
  if (!inTauri) return;
  await invoke("auth_forgot", { email });
}

export async function authReset(
  email: string,
  code: string,
  password: string,
): Promise<{ email: string } | null> {
  if (!inTauri) return { email };
  return invoke<{ email: string }>("auth_reset", { email, code, password });
}

export async function authLogout(): Promise<void> {
  if (!inTauri) return;
  await invoke("auth_logout");
}


