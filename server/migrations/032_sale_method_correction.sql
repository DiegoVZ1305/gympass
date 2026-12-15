-- Corregir la forma de cobro de una venta ya hecha. El error tipico es marcar QR cuando se
-- cobro en efectivo (o al reves): el importe es correcto, solo esta en la columna equivocada
-- del arqueo. Anular no sirve para eso, porque en cuanto el socio entra una vez el plan ya
-- empezo y `pos_validate_void` lo impide, y pasados dos dias tampoco se puede.
--
-- La correccion no toca el importe ni las sesiones: solo mueve la venta de columna y deja
-- su rastro. El metodo anterior se conserva para que el arqueo de ese dia se pueda explicar.
ALTER TABLE pos_sales ADD COLUMN method_fixed_from TEXT
  CHECK(method_fixed_from IS NULL OR method_fixed_from IN('cash','transfer','card'));
ALTER TABLE pos_sales ADD COLUMN method_fixed_reason TEXT;
ALTER TABLE pos_sales ADD COLUMN method_fixed_by TEXT;
ALTER TABLE pos_sales ADD COLUMN method_fixed_at INTEGER;

-- El rastro se exige en la base, no solo en el servicio, para que la copia de escritorio y la
-- del telefono tampoco puedan cambiar la forma de cobro en silencio.
CREATE TRIGGER pos_validate_method_fix BEFORE UPDATE OF payment_method ON pos_sales
WHEN OLD.payment_method<>NEW.payment_method BEGIN
 SELECT CASE WHEN OLD.status<>'paid' THEN RAISE(ABORT,'POS_METHOD_VOIDED') END;
 SELECT CASE WHEN NEW.method_fixed_at IS NULL OR NEW.method_fixed_by IS NULL
  OR NEW.method_fixed_reason IS NULL OR NEW.method_fixed_from IS NOT OLD.payment_method
  THEN RAISE(ABORT,'POS_METHOD_TRAIL') END;
END;
