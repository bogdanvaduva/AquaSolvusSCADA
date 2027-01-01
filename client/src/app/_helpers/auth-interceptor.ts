import { HTTP_INTERCEPTORS } from '@angular/common/http';
import { Injectable, Injector } from '@angular/core';
import { HttpEvent, HttpInterceptor, HttpHandler, HttpRequest, HttpErrorResponse } from '@angular/common/http';
import { Observable } from 'rxjs';
import { switchMap, tap } from 'rxjs/operators';

import { AuthService } from '../_services/auth.service';
import { ProjectService } from '../_services/project.service';
import { tagUnauthorizedInterceptorProvider } from './tag-unauthorized-interceptor';

const TOKEN_HEADER_KEY = 'x-access-token';
const USER_HEADER_KEY = 'x-auth-user';

@Injectable()
export class AuthInterceptor implements HttpInterceptor {

    constructor(private injector: Injector) {
    }

    intercept(req: HttpRequest<any>, next: HttpHandler): Observable<HttpEvent<any>> {
        const skipAuth = req.headers.has('Skip-Auth');
        const skipError = req.headers.has('Skip-Error');
        if (skipAuth || skipError) {
            let cleanHeaders = req.headers;
            if (skipAuth) {
                cleanHeaders = cleanHeaders.delete('Skip-Auth');
            }
            if (skipError) {
                cleanHeaders = cleanHeaders.delete('Skip-Error');
            }
            req = req.clone({ headers: cleanHeaders });
        }

        const authService = this.injector.get(AuthService);
        if (!skipAuth && !authService.isSessionReady() && this.needsSession(req)) {
            return authService.whenSessionReady().pipe(switchMap(() => this.send(req, next, authService, skipAuth, skipError)));
        }
        return this.send(req, next, authService, skipAuth, skipError);
    }

    /**
     * The API answers by user, but the settings, that tell how the session is kept, and the sign out
     */
    private needsSession(req: HttpRequest<any>): boolean {
        return /\/api\/(?!(settings|signout)([/?]|$))/.test(req.url);
    }

    private send(req: HttpRequest<any>, next: HttpHandler, authService: AuthService, skipAuth: boolean, skipError: boolean): Observable<HttpEvent<any>> {
        let sentToken: string = null;
        if (!skipAuth && authService.getUserToken) {
            const token = authService.getUserToken();
            if (token != null) {
                sentToken = token;
                const user = authService.getUser();

                if (user) {
                    let locuser = {user: user.username, groups: user.groups};
                    req = req.clone({ headers: req.headers.set(USER_HEADER_KEY, JSON.stringify(locuser)) });
                }
                req = req.clone({ headers: req.headers.set(TOKEN_HEADER_KEY, token) });
            }
        }
        return next.handle(req).pipe(
            tap((event: HttpEvent<any>) => {
            }, (err: any) => {
                if (err instanceof HttpErrorResponse) {
                    // 401 means the request is unauthenticated. A 403 means the
                    // user is authenticated but lacks permission; do not sign them out.
                    if (!skipError && err.status === 401 && !authService.isReplacedToken(sentToken)) {
                        authService.signOut();
                        const projectService = this.injector.get(ProjectService);
                        projectService.reload();
                    }
                }
            }
        ));
    }
}

export const httpInterceptorProviders = [
    { provide: HTTP_INTERCEPTORS, useClass: AuthInterceptor, multi: true },
    tagUnauthorizedInterceptorProvider
];
