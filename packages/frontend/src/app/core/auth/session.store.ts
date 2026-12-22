import { Injectable, computed, signal } from "@angular/core";

export interface SessionState {
  userId: string;
  tenantId: string;
  fullName: string;
  accessToken: string;
  customerId: string | null;
}

@Injectable({ providedIn: "root" })
export class SessionStore {
  // Access token stays strictly in memory — never localStorage.
  private readonly _session = signal<SessionState | null>(null);

  readonly session = this._session.asReadonly();
  readonly isAuthenticated = computed(() => this._session() !== null);

  setSession(next: SessionState | null): void {
    this._session.set(next);
  }

  clear(): void {
    this._session.set(null);
  }
}
