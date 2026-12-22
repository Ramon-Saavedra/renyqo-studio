import { performance } from 'node:perf_hooks';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
export interface HumanSession {
  id: string;
  principalId: string;
  csrf: string;
  createdAt: number;
  lastSeen: number;
}
const hash = (value: string) => createHash('sha256').update(value).digest();
function equal(left: string, right: string): boolean {
  return timingSafeEqual(hash(left), hash(right));
}
/** Local browser authentication state only. The HTTP adapter must supply actual request headers. */
export class LocalSession {
  private bootstrapDigest: Buffer | undefined;
  private bootstrapExpires = 0;
  private failures = 0;
  private readonly sessions = new Map<string, HumanSession>();
  private readonly writes = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly origin: string,
    private readonly now: () => number = () => performance.now(),
    private readonly revoked?: (session: string) => void,
  ) {
    if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))
      throw Error('Loopback origin required');
  }
  checkBrowser(
    headers: { host?: string; origin?: string; forwardedHost?: string; fetchSite?: string },
    write: boolean,
  ): void {
    if (headers.host !== new URL(this.origin).host || headers.forwardedHost !== undefined)
      throw Error('ORIGIN_REJECTED');
    if (headers.origin !== undefined && headers.origin !== this.origin)
      throw Error('ORIGIN_REJECTED');
    if (write && headers.origin !== this.origin) throw Error('ORIGIN_REJECTED');
    if (headers.origin === undefined && headers.fetchSite !== 'same-origin')
      throw Error('ORIGIN_REJECTED');
    if (headers.fetchSite !== undefined && headers.fetchSite !== 'same-origin')
      throw Error('ORIGIN_REJECTED');
  }
  bootstrap(): string {
    if (this.bootstrapDigest) throw Error('BOOTSTRAP_ALREADY_ISSUED');
    const token = randomBytes(32).toString('base64url');
    this.bootstrapDigest = hash(token);
    this.bootstrapExpires = this.now() + 60000;
    return token;
  }
  exchange(token: string, principalId: string): HumanSession {
    if (
      this.failures >= 5 ||
      !this.bootstrapDigest ||
      this.now() >= this.bootstrapExpires ||
      token.length > 128 ||
      !timingSafeEqual(hash(token), this.bootstrapDigest)
    ) {
      this.failures++;
      throw Error('AUTH_REQUIRED');
    }
    this.bootstrapDigest = undefined;
    const session: HumanSession = {
      id: randomBytes(32).toString('base64url'),
      principalId,
      csrf: randomBytes(32).toString('base64url'),
      createdAt: this.now(),
      lastSeen: this.now(),
    };
    this.sessions.set(hash(session.id).toString('hex'), {
      ...session,
      id: hash(session.id).toString('hex'),
    });
    return { ...session };
  }
  authenticate(
    cookie: string | undefined,
    csrf: string | undefined,
    write: boolean,
    touch = true,
  ): HumanSession {
    if (!cookie || cookie.length > 4096) throw Error('AUTH_REQUIRED');
    const pairs = cookie
      .split(';')
      .map((value) => value.trim())
      .filter((value) => value.startsWith('studio_session='));
    if (pairs.length !== 1) throw Error('AUTH_REQUIRED');
    const id = pairs[0]!.slice('studio_session='.length),
      session = this.sessions.get(hash(id).toString('hex'));
    if (!session) throw Error('AUTH_REQUIRED');
    const now = this.now();
    if (
      now - session.lastSeen >= 30 * 60 * 1000 ||
      now - session.createdAt >= 8 * 60 * 60 * 1000 ||
      now < session.lastSeen
    ) {
      this.logout(id);
      throw Error('AUTH_REQUIRED');
    }
    if (write && (!csrf || csrf.length > 128 || !equal(csrf, session.csrf)))
      throw Error('CSRF_REQUIRED');
    if (write) {
      let window = this.writes.get(hash(id).toString('hex'));
      if (!window || now - window.start >= 60000) {
        window = { start: now, count: 0 };
        this.writes.set(hash(id).toString('hex'), window);
      }
      if (window.count >= 10) throw Error('RATE_LIMITED');
      window.count++;
    }
    if (touch) session.lastSeen = now;
    return { ...session, id };
  }
  cookie(session: HumanSession): string {
    return 'studio_session=' + session.id + '; Path=/api/v1; HttpOnly; SameSite=Strict';
  }
  logout(id: string): void {
    const key = hash(id).toString('hex');
    this.writes.delete(key);
    if (this.sessions.delete(key)) this.revoked?.(key);
  }
  close(): void {
    for (const key of this.sessions.keys()) this.revoked?.(key);
    this.sessions.clear();
    this.writes.clear();
    this.bootstrapDigest = undefined;
  }
}
