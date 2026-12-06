-- Las ventas con plan solo pueden anularse dentro de los dos días siguientes a su fecha.
-- Pasado ese plazo el cobro ya entró a la caja del mes y se corrige con otro movimiento,
-- no borrando la venta. Las ventas de solo productos siguen sin plazo.
DROP TRIGGER pos_validate_void;
CREATE TRIGGER pos_validate_void BEFORE UPDATE OF status ON pos_sales WHEN OLD.status='paid' AND NEW.status='void' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM pos_memberships m WHERE m.sale_id=OLD.id AND (
  (m.unit<>'sessions' AND m.start_date<=NEW.void_local_date)
  OR m.sessions_remaining<m.sessions_total OR EXISTS(SELECT 1 FROM pos_membership_uses u WHERE u.membership_id=m.id)
 )) THEN RAISE(ABORT,'POS_STARTED') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM pos_memberships m WHERE m.sale_id=OLD.id)
  AND julianday(NEW.void_local_date)-julianday(OLD.local_date)>2 THEN RAISE(ABORT,'POS_VOID_WINDOW') END;
END;
