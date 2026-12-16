// Import this first: loads api/.env (if present) before any module reads process.env.
try {
  process.loadEnvFile();
} catch {
  /* no .env file: use the real environment */
}
