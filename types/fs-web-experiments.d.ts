// Types for the browser globals of Flagsmith Web Experiments.
// Add `"types": ["flagsmith-web-experiments"]` (or a triple-slash reference) to use them.

export interface FsweVariant {
  /** Variant key Flagsmith assigned ("control" or the variation's key); null for non-multivariate flags. */
  variant: string | null;
  /** True when this visitor is enrolled in a running experiment on the flag. */
  inExperiment: boolean;
  experimentId: number | null;
}

export interface FsweTiming {
  /** Flags came from this browser's cache, so the page was not hidden. */
  fromCache: boolean;
  /** How long the page was hidden while flags loaded (ms). */
  hiddenMs: number;
  /** When Flagsmith's answer arrived (ms since navigation start), or null. */
  flagsMs: number | null;
  /** When variations were applied and `ready` resolved (ms since navigation start). */
  readyMs: number | null;
}

export interface FsweTrackOptions {
  /** Numeric value for Sum / Mean metrics, e.g. order value. */
  value?: number | string;
  metadata?: Record<string, unknown>;
}

export interface Fswe {
  readonly version: string;
  /** The Flagsmith identity used for this visitor. */
  readonly identity: string;
  /** True in visual-editor mode (?fs_edit=1); experiments are paused. */
  readonly editing: boolean;
  /** Variants of every enabled web_* flag, by flag name. */
  readonly variants: Record<string, FsweVariant>;
  /** Resolves once variations are applied (or Flagsmith could not be reached). */
  readonly ready: Promise<Record<string, FsweVariant>>;
  readonly timing: FsweTiming;
  /** Record a conversion event; the name must match a Flagsmith metric. */
  track(event: string, options?: FsweTrackOptions): void;
  /** Send queued events now. */
  flush(): Promise<void>;
  /** Apply a variation's JSON to the page without recording anything. */
  preview(value: string | object): { touched: number; error?: string };
  /** Forget this browser's anonymous id, cache, traits and exposures. */
  reset(): void;
}

export interface FsweConfig {
  api?: string;
  environmentKey?: string;
  eventsUrl?: string;
  prefix?: string;
  goalsFlag?: string;
  timeout?: number;
  identity?: string;
  traits?: Record<string, string | number | boolean>;
  antiFlicker?: boolean;
  collectTraits?: boolean;
  /** Apply the last known flags at once for returning visitors (default true). */
  cache?: boolean;
  /** Seconds a cached answer may be used (default 7 days). */
  cacheMaxAge?: number;
  debug?: boolean;
  editorSrc?: string;
}

declare global {
  interface Window {
    fswe?: Fswe;
    /** Set before the script tag as an alternative to data-* attributes. */
    fsweConfig?: FsweConfig;
  }
}
