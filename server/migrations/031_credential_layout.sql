-- Credenciales con mas personalizacion: color de fondo del cuerpo y orientacion de la tarjeta.
-- El fondo nulo es el blanco de siempre, y la orientacion vertical es la que ya se imprimia.
ALTER TABLE settings ADD COLUMN credential_background TEXT DEFAULT NULL
  CHECK(credential_background IS NULL OR (length(credential_background)=7 AND credential_background LIKE '#%'));
ALTER TABLE settings ADD COLUMN credential_orientation TEXT NOT NULL DEFAULT 'vertical'
  CHECK(credential_orientation IN ('vertical','horizontal'));
