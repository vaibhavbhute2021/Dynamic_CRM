import { HttpClient } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
import type { RbacScope } from "@dynamic-crm/shared-types";
import { Observable, tap } from "rxjs";
import { environment } from "../../../environments/environment";
import { RealtimeStore } from "../realtime/realtime.store";
import { PermissionStore } from "./permission.store";
import { SessionStore } from "./session.store";

export interface LoginResponse {
  status: "authenticated" | "mfa_required" | "mfa_enrollment_required";
  accessToken?: string;
  challengeToken?: string;
  enrollmentToken?: string;
  user?: {
    id: string;
    tenantId: string;
    fullName: string;
    customerId: string | null;
  };
}

export interface RbacMeResponse {
  userId: string;
  tenantId: string;
  customerId: string | null;
  isOwner: boolean;
  scopes: Record<string, RbacScope>;
  fields: Record<string, Record<string, string>>;
}

@Injectable({ providedIn: "root" })
export class AuthApiService {
  private readonly http = inject(HttpClient);
  private readonly sessionStore = inject(SessionStore);
  private readonly permissionStore = inject(PermissionStore);
  private readonly realtime = inject(RealtimeStore);

  login(email: string, password: string): Observable<LoginResponse> {
    return this.http
      .post<LoginResponse>(`${environment.apiBaseUrl}/auth/login`, { email, password })
      .pipe(tap((res) => this.applyAuthResult(res)));
  }

  verifyMfa(challengeToken: string, code: string): Observable<LoginResponse> {
    return this.http
      .post<LoginResponse>(`${environment.apiBaseUrl}/auth/mfa/verify`, { challengeToken, code })
      .pipe(tap((res) => this.applyAuthResult(res)));
  }

  refresh(): Observable<{ accessToken: string }> {
    return this.http.post<{ accessToken: string }>(`${environment.apiBaseUrl}/auth/refresh`, {});
  }

  logout(): Observable<void> {
    return this.http.post<void>(`${environment.apiBaseUrl}/auth/logout`, {}).pipe(
      tap(() => {
        this.sessionStore.clear();
        this.permissionStore.clear();
        this.realtime.disconnect();
      }),
    );
  }

  forgotPassword(email: string): Observable<{ accepted: boolean }> {
    return this.http.post<{ accepted: boolean }>(`${environment.apiBaseUrl}/auth/forgot-password`, {
      email,
    });
  }

  resetPassword(token: string, password: string): Observable<{ reset: boolean }> {
    return this.http.post<{ reset: boolean }>(`${environment.apiBaseUrl}/auth/reset-password`, {
      token,
      password,
    });
  }

  loadEffectivePermissions(): Observable<RbacMeResponse> {
    return this.http.get<RbacMeResponse>(`${environment.apiBaseUrl}/rbac/me`).pipe(
      tap((me) => {
        const scopes = new Map<string, RbacScope>(Object.entries(me.scopes));
        this.permissionStore.setPermissions(me.isOwner, scopes);
      }),
    );
  }

  private applyAuthResult(res: LoginResponse): void {
    if (res.status === "authenticated" && res.accessToken && res.user) {
      this.sessionStore.setSession({
        userId: res.user.id,
        tenantId: res.user.tenantId,
        fullName: res.user.fullName,
        customerId: res.user.customerId,
        accessToken: res.accessToken,
      });
      this.realtime.connect(res.accessToken);
    }
  }
}
