export const environment = {
  production: true,
  // Production Cloudflare Pages (app.<domain>) calls AWS Lightsail API (api.<domain>)
  // sharing the same apex domain so HttpOnly; Secure; SameSite=Strict refresh cookies apply.
  apiBaseUrl: "https://api.yourdomain.com/api/v1",
  wsUrl: "https://api.yourdomain.com",
} as const;
