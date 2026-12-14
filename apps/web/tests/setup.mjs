// Ensure no test accidentally connects to a real database from .env.local
process.env.DATABASE_URL = 'postgresql://dummy:dummy@localhost:5432/cafechaska_test';
process.env.POSTGRES_URL = 'postgresql://dummy:dummy@localhost:5432/cafechaska_test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'vitest-dummy-jwt-secret-at-least-32-chars';
process.env.FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';
process.env.REGISTRATION_SECRET = process.env.REGISTRATION_SECRET || 'vitest-registration-secret';
