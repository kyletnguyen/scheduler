/** Set at build time from the root package.json (vite.config.ts → define). */
declare const __APP_VERSION__: string;
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
export const RELEASES_URL = 'https://github.com/kyletnguyen/scheduler/releases/latest';
