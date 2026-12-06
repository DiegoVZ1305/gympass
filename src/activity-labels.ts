/**
 * Traduce las claves técnicas que guardan las auditorías a una frase en español que diga
 * qué se hizo. Las usan la Actividad de la plataforma (superadministrador) y el Registro de
 * cambios de cada gimnasio, para que una fila se entienda sin conocer el nombre interno.
 */
export type ActivityEntry = { action: string; entity_id?: string | null };

/** Actividad del registro central: cuentas, gimnasios, soporte y avisos. */
const platformActions: Record<string, string> = {
  'platform.bootstrap': 'Creó la plataforma y la cuenta de superadministrador',
  'session.login': 'Inició sesión en la plataforma',
  'session.mobile_login': 'Inició sesión desde la aplicación móvil',
  'session.logout': 'Cerró su sesión',
  'session.kiosk': 'Dejó un dispositivo en modo recepción',
  'session.kiosk_ended': 'Salió del modo recepción',
  'gym.created': 'Creó el gimnasio',
  'gym.deleted': 'Dio de baja el gimnasio',
  'gym.restored_from_delete': 'Restauró el gimnasio dado de baja',
  'gym.updated': 'Cambió los datos del gimnasio',
  'gym.archived': 'Archivó el gimnasio',
  'gym.restored': 'Sacó el gimnasio del archivo',
  'gym.suspended': 'Suspendió el gimnasio',
  'gym.activated': 'Reactivó el gimnasio',
  'gym.terms.accepted': 'Aceptó los términos de uso y la política de privacidad',
  'invitation.created': 'Invitó a una persona a este gimnasio',
  'invitation.accepted': 'Aceptó la invitación y creó su cuenta',
  'member.created': 'Creó un usuario del gimnasio',
  'member.password_changed': 'Cambió la contraseña de un usuario',
  'membership.updated': 'Cambió el rol o el acceso de un usuario',
  'support.started': 'Entró al gimnasio en modo soporte',
  'support.ended': 'Terminó la sesión de soporte',
  'password.changed': 'Cambió su propia contraseña',
  'recovery.created': 'Generó un enlace de recuperación de cuenta',
  'recovery.accepted': 'Recuperó su cuenta con el enlace',
  'recovery.administrative': 'Recuperó su cuenta con la clave administrativa',
  'announcement.sent': 'Envió un aviso a los gimnasios',
  'announcement.revoked': 'Retiró un aviso',
  'backup.created': 'Creó una copia de respaldo del gimnasio',
  'backup.downloaded': 'Descargó una copia de respaldo del gimnasio',
  'backup.restored': 'Restauró el gimnasio desde una copia',
  'backup.imported': 'Importó una copia a este gimnasio',
  'platform.backup': 'Creó una copia de toda la plataforma',
  'platform.backup_download': 'Descargó una copia de toda la plataforma',
  'support.request': 'Operó el gimnasio desde una sesión de soporte',
  'billing.configured': 'Configuró la mensualidad del gimnasio',
  'billing.payment_created': 'Registró el pago de una mensualidad',
  'billing.payment_voided': 'Anuló el pago de una mensualidad',
};

/** Registro de cambios dentro de un gimnasio: socios, accesos, caja y configuración. */
const gymActions: Record<string, string> = {
  'person.created': 'Dio de alta a una persona',
  'person.updated': 'Editó la ficha de una persona',
  'person.deleted': 'Dio de baja a una persona',
  'person.restored': 'Restauró a una persona dada de baja',
  'zone.created': 'Creó una zona de acceso',
  'zone.updated': 'Editó una zona de acceso',
  'schedule.created': 'Creó un horario',
  'schedule.updated': 'Editó un horario',
  'credential.issued': 'Emitió una credencial',
  'credential.revoked': 'Anuló una credencial',
  'credential.shared': 'Compartió una credencial con su dueño',
  'device.created': 'Autorizó un dispositivo',
  'device.revoked': 'Retiró el permiso de un dispositivo',
  'renewal.notified': 'Marcó una renovación como avisada',
  'renewal.pending': 'Devolvió una renovación a pendientes',
  'calendar.saved': 'Guardó un día del calendario',
  'calendar.deleted': 'Borró un día del calendario',
  'period.closed': 'Cerró el mes',
  'period.reopened': 'Reabrió el mes',
  'visit.created': 'Registró una visita',
  'visit.checked_out': 'Cerró la salida de una visita',
  'visit.cancelled': 'Canceló una visita',
  'invitation.issued': 'Entregó una invitación',
  'invitation.personalized': 'Personalizó una invitación',
  'invitation.background.updated': 'Cambió el fondo de las invitaciones',
  'invitation_batch.created': 'Creó un lote de invitaciones',
  'invitation_batch.appended': 'Añadió invitaciones a un lote',
  'invitation_batch.imported': 'Importó invitaciones a un lote',
  'invitation_batch.updated': 'Editó un lote de invitaciones',
  'invitation_batch.archived': 'Archivó un lote de invitaciones',
  'invitation_batch.unarchived': 'Sacó del archivo un lote de invitaciones',
  'invitation_batch.delivery': 'Registró la entrega de invitaciones',
  'invitation_template.created': 'Guardó una plantilla de invitación',
  'invitation_template.applied': 'Aplicó una plantilla de invitación',
  'invitation_template.deleted': 'Borró una plantilla de invitación',
  'blocklist.added': 'Añadió un documento a la lista de bloqueo',
  'blocklist.removed': 'Quitó un documento de la lista de bloqueo',
  'settings.updated': 'Cambió la configuración del gimnasio',
  'member.updated': 'Cambió el acceso de un usuario del gimnasio',
  'pos.product.created': 'Creó un producto',
  'pos.product.updated': 'Editó un producto',
  'pos.stock.adjusted': 'Ajustó las existencias de un producto',
  'pos.plan.created': 'Creó un plan',
  'pos.plan.updated': 'Editó un plan',
  'pos.plan.replaced': 'Reemplazó el plan en curso de un socio',
  'pos.sale.created': 'Registró una venta',
  'pos.sale.voided': 'Anuló una venta',
  'gym_session.corrected': 'Corrigió las horas de una visita',
};

/** Último recurso: `grupo.accion` se muestra legible en vez de en clave. */
function readable(action: string) {
  const text = action.replaceAll('_', ' ').replaceAll('.', ' · ');
  return text.charAt(0).toLocaleUpperCase('es') + text.slice(1);
}

export function platformActionLabel(action: string) {
  return platformActions[action] ?? readable(action);
}

export function gymActionLabel(action: string) {
  return gymActions[action] ?? readable(action);
}

/**
 * El dato que acompaña a la acción cuando aporta algo: un mes, un documento, una versión.
 * Los identificadores internos y el JSON de las correcciones se dejan fuera; ese detalle
 * tiene su propio desplegable.
 */
export function activityDetail(entry: ActivityEntry): string {
  const id = (entry.entity_id ?? '').trim();
  if (!id || entry.action === 'gym_session.corrected') return '';
  if (entry.action === 'period.closed' || entry.action === 'period.reopened') return 'Mes ' + id;
  if (entry.action === 'blocklist.added' || entry.action === 'blocklist.removed') return 'Documento ' + id;
  if (entry.action === 'member.updated' || entry.action === 'gym.terms.accepted') return id;
  if (entry.action === 'support.request') return id;
  if (entry.action === 'calendar.saved' || entry.action === 'calendar.deleted') return id;
  return '';
}
