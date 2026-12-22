import { HttpErrorResponse, HttpInterceptorFn } from "@angular/common/http";
import { inject } from "@angular/core";
import { Router } from "@angular/router";
import { catchError, switchMap, throwError } from "rxjs";
import { environment } from "../../../environments/environment";
import { AuthApiService } from "./auth-api.service";
import { PermissionStore } from "./permission.store";
import { SessionStore } from "./session.store";

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const sessionStore = inject(SessionStore);
  const permissionStore = inject(PermissionStore);
  const authApi = inject(AuthApiService);
  const router = inject(Router);

  const isApiCall = req.url.startsWith(environment.apiBaseUrl);
  const token = sessionStore.session()?.accessToken;

  const requestWithAuth = isApiCall
    ? req.clone({
        withCredentials: true,
        setHeaders: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(req.headers.has("x-request-id") ? {} : { "x-request-id": crypto.randomUUID() }),
        },
      })
    : req;

  return next(requestWithAuth).pipe(
    catchError((err: unknown) => {
      if (
        err instanceof HttpErrorResponse &&
        err.status === 401 &&
        isApiCall &&
        !req.url.endsWith("/auth/login") &&
        !req.url.endsWith("/auth/refresh")
      ) {
        return authApi.refresh().pipe(
          switchMap((refreshed) => {
            const cur = sessionStore.session();
            if (cur) {
              sessionStore.setSession({ ...cur, accessToken: refreshed.accessToken });
            }
            const retried = requestWithAuth.clone({
              setHeaders: { Authorization: `Bearer ${refreshed.accessToken}` },
            });
            return next(retried);
          }),
          catchError((refreshErr) => {
            sessionStore.clear();
            permissionStore.clear();
            void router.navigateByUrl("/login");
            return throwError(() => refreshErr);
          }),
        );
      }
      return throwError(() => err);
    }),
  );
};
