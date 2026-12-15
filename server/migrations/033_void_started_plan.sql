-- Anular una venta cuyo plan ya empezo o ya consumio sesiones.
--
-- Hasta ahora `pos_validate_void` lo prohibia siempre: en cuanto el socio registraba una
-- entrada, la venta quedaba congelada y el gimnasio se quedaba sin ninguna salida. El motivo
-- original es bueno (una venta consumida no se borra como si no hubiera pasado nada), pero la
-- regla tapaba tambien el caso legitimo: inscribir al socio equivocado, cobrar dos veces, o un
-- plan que no era el que se pidio, y darse cuenta despues de la primera entrada.
--
-- Ahora se puede, pero nunca por descuido: hay que pedirlo expresamente marcando `void_started`,
-- y el plazo de dos dias sigue en pie, asi que una venta vieja se corrige con un movimiento de
-- caja como siempre. Las entradas que el socio ya registro no se borran: son historia, y el
-- plan pasa a anulado, de modo que deja de abrir la puerta desde ese momento.
ALTER TABLE pos_sales ADD COLUMN void_started INTEGER NOT NULL DEFAULT 0
  CHECK(void_started IN(0,1));

DROP TRIGGER pos_validate_void;
CREATE TRIGGER pos_validate_void BEFORE UPDATE OF status ON pos_sales WHEN OLD.status='paid' AND NEW.status='void' BEGIN
 SELECT CASE WHEN NEW.void_started<>1 AND EXISTS(SELECT 1 FROM pos_memberships m WHERE m.sale_id=OLD.id AND (
  (m.unit<>'sessions' AND m.start_date<=NEW.void_local_date)
  OR m.sessions_remaining<m.sessions_total OR EXISTS(SELECT 1 FROM pos_membership_uses u WHERE u.membership_id=m.id)
 )) THEN RAISE(ABORT,'POS_STARTED') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM pos_memberships m WHERE m.sale_id=OLD.id)
  AND julianday(NEW.void_local_date)-julianday(OLD.local_date)>2 THEN RAISE(ABORT,'POS_VOID_WINDOW') END;
END;
