import type { Issue } from "../provider";
import { guideErrors } from "./outcomes";
import type { SolLogin, Transport } from "./soap";

/** Created once in SUNAT's SOL menu, only for guides. `clientSecret` is a secret, as the SOL password is. */
export type GuideCredentials = { clientId: string; clientSecret: string };

/** Both end in "/". `scope` is what the token is asked for. */
export type GuideEndpoints = { login: string; guides: string; scope: string };

export type RestFailure =
  /** SUNAT said no. `issues` has what it wrote, and may be empty. */
  | { kind: "error"; status: number; issues: Issue[] }
  /** It gave no token, so it never got what we wanted to send. `refused`: because of the credentials. */
  | { kind: "no_token"; refused: boolean; issues: Issue[] }
  /** Time ran out, the connection was cut or the answer makes no sense: SUNAT may have done what we asked. */
  | { kind: "no_answer"; issues: Issue[] };
export type RestAnswer = { kind: "result"; status: number; body: object } | RestFailure;

const TIMEOUT_MS = 30_000;
/** A token is renewed this long before it ends. */
const MARGIN_MS = 60_000;
const NO_ANSWER: Issue = { code: "NO_ANSWER", message: "SUNAT no respondió" };

type Token = { value: string; until: number };
type Reply = { status: number; body: object | null } | null;

/** SUNAT's REST service of guides. It never throws: not knowing what happened is an answer too. */
export class GuideRest {
  private readonly transport: Transport;
  /** Only in memory: it opens the door as the password does. */
  private token: Token | null = null;

  constructor(
    private readonly endpoints: GuideEndpoints,
    private readonly login: SolLogin,
    private readonly credentials: GuideCredentials,
    transport: Partial<Transport> = {},
  ) {
    // Called on its own, as Workers ask.
    this.transport = { fetch: (input, init) => fetch(input, init), timeoutMs: TIMEOUT_MS, ...transport };
  }

  async call(method: "GET" | "POST", path: string, body?: object): Promise<RestAnswer> {
    const before = this.token;
    const token = await this.logIn();
    if ("kind" in token) return token;
    const headers: Record<string, string> = {
      authorization: `Bearer ${token.value}`,
      accept: "application/json",
    };
    if (body) headers["content-type"] = "application/json";
    const url = `${this.endpoints.guides}${path}`;
    const reply = await this.fetch(url, { method, headers, ...(body && { body: JSON.stringify(body) }) });
    if (!reply) return { kind: "no_answer", issues: [NO_ANSWER] };
    const { status } = reply;
    if (status === 401) {
      if (this.token === token) this.token = null;
      // SUNAT may end a token before its time. If it is the login that is wrong, a new one will tell.
      if (token === before) return this.call(method, path, body);
    }
    if (status === 200 && reply.body) return { kind: "result", status, body: reply.body };
    return { kind: "error", status, issues: guideErrors(reply.body, status) };
  }

  private async logIn(): Promise<Token | RestFailure> {
    if (this.token && this.token.until > Date.now()) return this.token;
    const { clientId, clientSecret } = this.credentials;
    const { ruc, user, password } = this.login;
    const reply = await this.fetch(`${this.endpoints.login}${encodeURIComponent(clientId)}/oauth2/token/`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "password",
        scope: this.endpoints.scope,
        client_id: clientId,
        client_secret: clientSecret,
        username: ruc + user,
        password,
      }).toString(),
    });
    if (!reply) return { kind: "no_token", refused: false, issues: [NO_ANSWER] };
    const { access_token: value, expires_in: seconds } = (reply.body ?? {}) as Record<string, unknown>;
    if (reply.status === 200 && typeof value === "string" && value) {
      this.token = { value, until: Date.now() + (Number(seconds) || 0) * 1000 - MARGIN_MS };
      return this.token;
    }
    // SUNAT can only refuse who we are. Another 4xx without its JSON may be of a proxy in front of it.
    const isTryLater = reply.status < 400 || reply.status >= 500 || [408, 429].includes(reply.status);
    const refused = !isTryLater && (reply.body !== null || [400, 401, 403].includes(reply.status));
    // Its text is not kept: it is about the login, and could repeat it.
    const message = refused
      ? "SUNAT no aceptó las credenciales de guías o el usuario SOL"
      : `SUNAT no dio acceso al servicio de guías (HTTP ${reply.status})`;
    return { kind: "no_token", refused, issues: [{ code: `HTTP_${reply.status}`, message }] };
  }

  private async fetch(url: string, init: RequestInit): Promise<Reply> {
    // Outside the `try`: a mistake of ours must not look like SUNAT's silence.
    const signal = AbortSignal.timeout(this.transport.timeoutMs);
    let status: number;
    let text: string;
    try {
      // The login must not follow a redirect to somewhere else.
      const response = await this.transport.fetch(url, { ...init, redirect: "manual", signal });
      status = response.status;
      text = await response.text();
    } catch {
      return null;
    }
    try {
      const body: unknown = JSON.parse(text);
      return { status, body: typeof body === "object" ? body : null };
    } catch {
      return { status, body: null };
    }
  }
}
