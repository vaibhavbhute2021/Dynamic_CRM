import { ChangeDetectionStrategy, Component } from "@angular/core";

@Component({
  selector: "app-status-overview",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="space-y-6">
      <div class="flex items-center justify-between">
        <h1 class="text-xl font-semibold text-slate-900" i18n="@@foundation.title">
          Operations Console
        </h1>
        <span
          class="inline-flex items-center gap-2 rounded-md bg-emerald-50 px-2.5 py-1 text-sm font-medium text-emerald-700"
        >
          <span class="h-2 w-2 rounded-full bg-emerald-700" aria-hidden="true"></span>
          <span i18n="@@foundation.statusReady">Foundation Ready</span>
        </span>
      </div>

      <section class="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 class="text-sm font-semibold text-slate-900" i18n="@@foundation.deploymentHeading">
          Deployment Topology
        </h2>
        <dl class="mt-3 grid grid-cols-1 gap-4 text-sm md:grid-cols-3">
          <div class="rounded-md bg-slate-50 p-3 border border-slate-200">
            <dt class="text-slate-600" i18n="@@foundation.frontendLabel">Frontend</dt>
            <dd class="mt-1 font-mono text-sm text-slate-900">Cloudflare Pages (Angular 20+)</dd>
          </div>
          <div class="rounded-md bg-slate-50 p-3 border border-slate-200">
            <dt class="text-slate-600" i18n="@@foundation.backendLabel">Backend</dt>
            <dd class="mt-1 font-mono text-sm text-slate-900">AWS Lightsail (Node 22 + Express 5)</dd>
          </div>
          <div class="rounded-md bg-slate-50 p-3 border border-slate-200">
            <dt class="text-slate-600" i18n="@@foundation.databaseLabel">Database</dt>
            <dd class="mt-1 font-mono text-sm text-slate-900">Lightsail PG 17 (RLS + Partitions)</dd>
          </div>
        </dl>
      </section>
    </div>
  `,
})
export class StatusOverviewComponent {}
