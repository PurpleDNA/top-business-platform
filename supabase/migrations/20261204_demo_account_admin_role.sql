-- DEMO DATABASE ONLY (uyciucnwqgholxsnskct). Do NOT run on production.
--
-- The portfolio demo account lands on the admin dashboard and uses the
-- "Driver app" switch (app/components/DemoViewSwitch.tsx) to open /drive.
-- 'admin' rather than 'super-admin' so public visitors can't manage users
-- or change bread prices.
UPDATE public.users
SET role = 'admin'
WHERE email = 'greatguy99@gmail.com';
