-- Optional contact email per employee (used for per-person schedule emails).
-- NULL when not set.
ALTER TABLE employees ADD COLUMN email TEXT;
