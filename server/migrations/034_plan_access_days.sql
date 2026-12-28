-- Dias de la semana en que un plan deja entrar: digitos en orden, 0=domingo ... 6=sabado
-- ('135' es lunes, miercoles y viernes). NULL significa todos los dias, asi que los planes y
-- las membresias que ya existen no cambian. La membresia guarda los dias con que se vendio.
ALTER TABLE pos_plans ADD COLUMN access_days TEXT CHECK(access_days IS NULL OR (access_days<>'' AND access_days NOT GLOB '*[^0-6]*'));
ALTER TABLE pos_memberships ADD COLUMN access_days TEXT CHECK(access_days IS NULL OR (access_days<>'' AND access_days NOT GLOB '*[^0-6]*'));
