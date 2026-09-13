import type { StaplerApi } from '../../../preload/stapler';

declare global {
  interface Window {
    /** The puck's ONLY bridge to main (src/preload/stapler.ts). */
    stapler: StaplerApi;
  }
}

export {};
