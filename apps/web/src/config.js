// Centralized config for API URLs
// Uses same-origin Next.js API routes by default (backed by Neon Postgres)
export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? '';
export const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
