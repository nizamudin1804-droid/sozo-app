export function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim());
}

export function isValidPhone(value) {
  const cleaned = String(value).replace(/[\s\-().]/g, '');
  return /^\+?[1-9]\d{6,14}$/.test(cleaned);
}

export function normalizePhone(value) {
  return String(value).replace(/[\s\-().]/g, '');
}

export function isValidUsername(value) {
  return /^[a-zA-Z0-9_]{3,24}$/.test(String(value).trim());
}

export function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters long';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter';
  }
  if (!/[0-9!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)) {
    return 'Password must include at least one number or symbol';
  }
  return null;
}

export function sanitizeText(input, maxLength = 2000) {
  if (typeof input !== 'string') return '';
  return input.trim().slice(0, maxLength);
}
