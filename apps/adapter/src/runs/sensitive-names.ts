// Environment variable names that usually hold a secret: hidden from previews and redacted from installer output.
export const sensitiveVariable = /(?:key|token|secret|pass(?:word|phrase|wd)?|credential|authorization|cookie)(?:_|$)/i;
