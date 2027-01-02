/**
 * Traduce las claves técnicas que guardan las auditorías a una frase corriente en español.
 * Las usan la Actividad de la plataforma (superadministrador) y el Registro de cambios de
 * cada gimnasio: la fila ya dice quién y cuándo, así que aquí solo va qué pasó, contado
 * como lo contaría una persona («Se vendió un plan», «Se actualizó un producto»). Cuando
 * la acción recae sobre la propia cuenta se habla de quien la hizo («Entró a la plataforma»).
 */
export type ActivityEntry = { action: string; entity_id?: string | null };

/** Actividad del registro central: cuentas, gimnasios, soporte, copias y cobros. */
const platformActions: Record<string, string> = {
  'platform.bootstrap': 'Se creó la plataforma y su primera cuenta',
  'session.login': 'Entró a la plataforma',
  'session.mobile_login': 'Entró desde el celular',
  'session.logout': 'Salió de la plataforma',
  'connection.authorized': 'Autorizó cambiar el modo de conexión de un equipo',
  'connection.applied': 'Un equipo aplicó el cambio de modo de conexión',
  'gym.local_lock.claimed': 'Un dispositivo se quedó el gimnasio en uso exclusivo',
  'gym.local_lock.released': 'Se liberó el uso exclusivo del gimnasio',
  'device.order.isolated': 'Pidió que un equipo pase a modo local independiente',
  'device.order.server': 'Pidió que un equipo vuelva a trabajar con el servidor',
  'device.order.cancelled': 'Canceló el cambio de modo pedido a un equipo',
  'session.kiosk': 'Dejó un dispositivo en modo recepción',
  'session.kiosk_ended': 'Sacó un dispositivo del modo recepción',
  'gym.created': 'Se creó el gimnasio',
  'gym.deleted': 'Se dio de baja el gimnasio',
  'gym.restored_from_delete': 'Se devolvió al panel un gimnasio dado de baja',
  'gym.purged': 'Se eliminó para siempre un gimnasio dado de baja y todos sus datos',
  'gym.updated': 'Se cambiaron los datos del gimnasio',
  'gym.archived': 'Se archivó el gimnasio',
  'gym.restored': 'Se sacó el gimnasio del archivo',
  'gym.suspended': 'Se suspendió el gimnasio',
  'gym.activated': 'Se reactivó el gimnasio',
  'gym.terms.accepted': 'Se aceptaron los términos y la política de privacidad',
  'invitation.created': 'Se invitó a alguien a este gimnasio',
  'invitation.accepted': 'Aceptó su invitación y creó su cuenta',
  'member.created': 'Se creó un usuario del gimnasio',
  'member.password_changed': 'Se cambió la contraseña de un usuario',
  'membership.updated': 'Se cambió el rol o el acceso de un usuario',
  'support.started': 'Entró al gimnasio para darle soporte',
  'support.ended': 'Terminó el soporte al gimnasio',
  'support.request': 'Hizo un cambio dentro del soporte',
  'password.changed': 'Cambió su propia contraseña',
  'recovery.created': 'Se generó un enlace para recuperar una cuenta',
  'recovery.requested': 'Pidió un enlace para recuperar su cuenta',
  'recovery.accepted': 'Recuperó su cuenta con el enlace',
  'recovery.administrative': 'Recuperó su cuenta con la clave administrativa',
  'announcement.sent': 'Se envió un aviso a los gimnasios',
  'announcement.revoked': 'Se retiró un aviso',
  'backup.created': 'Se guardó una copia del gimnasio',
  'backup.downloaded': 'Se descargó una copia del gimnasio',
  'backup.restored': 'Se restauró el gimnasio desde una copia',
  'backup.imported': 'Se importó una copia a este gimnasio',
  'backup.removed': 'Se borró una copia guardada del gimnasio',
  'backup.retention': 'Se cambió cuántas copias guarda el gimnasio',
  'sync.conflict': 'Una copia sin conexión envió cambios que requieren revisión',
  'sync.staff_rejected': 'Se rechazó un cambio de personal enviado desde una copia',
  'platform.backup': 'Se guardó una copia de toda la plataforma',
  'platform.backup_download': 'Se descargó la copia de toda la plataforma',
  'platform.backup_deleted': 'Se borró una copia de toda la plataforma',
  'platform.backup_imported': 'Se subió y verificó una copia de toda la plataforma',
  'platform.backup_checked': 'Se comprobó una copia de toda la plataforma',
  'sound.voice_created': 'Se creó una voz de acceso',
  'sound.voice_updated': 'Se cambiaron los datos de una voz de acceso',
  'sound.voice_removed': 'Se quitó una voz de acceso del catálogo',
  'sound.clip_uploaded': 'Se subió un audio de acceso',
  'sound.clip_removed': 'Se borró un audio de acceso',
  'sound.restored': 'Un audio volvió a ser el que trae la aplicación',
  'sound.default_changed': 'Se cambió la voz predeterminada de los equipos nuevos',
  'account.created': 'Se creó una cuenta central',
  'account.updated': 'Se cambiaron los datos de una cuenta central',
  'account.password_changed': 'Se cambió la contraseña de una cuenta central',
  'account.totp_enabled': 'Se activó el segundo factor de una cuenta',
  'account.totp_disabled': 'Se quitó el segundo factor de una cuenta',
  'account.totp_recovery_used': 'Se entró con un código de recuperación',
  'account.totp_recovery_renewed': 'Se rehicieron los códigos de recuperación',
  'alerts.configured': 'Se cambiaron los avisos por correo del servidor',
  'session.policy_changed': 'Se cambió cuánto dura una sesión',
  'session.revoked': 'Se cerró una sesión desde el panel',
  'installer.published': 'Se publicó un instalador para descargar',
  'installer.removed': 'Se borró un instalador del servidor',
  'billing.configured': 'Se fijó la mensualidad del gimnasio',
  'billing.payment_created': 'Se cobró una mensualidad',
  'billing.payment_voided': 'Se anuló el cobro de una mensualidad',
};

/** Registro de cambios dentro de un gimnasio: socios, accesos, caja y configuración. */
const gymActions: Record<string, string> = {
  'person.created': 'Se registró a una persona nueva',
  'person.updated': 'Se actualizaron los datos de una persona',
  'person.deleted': 'Se dio de baja a una persona',
  'person.restored': 'Se reactivó a una persona',
  'zone.created': 'Se creó una zona de acceso',
  'zone.updated': 'Se actualizó una zona de acceso',
  'schedule.created': 'Se creó un horario',
  'schedule.updated': 'Se actualizó un horario',
  'credential.issued': 'Se emitió una credencial',
  'credential.revoked': 'Se anuló una credencial',
  'credential.shared': 'Se le envió su credencial a un socio',
  'device.created': 'Se autorizó un dispositivo',
  'device.revoked': 'Se le quitó el permiso a un dispositivo',
  'renewal.notified': 'Se avisó de una renovación',
  'renewal.pending': 'Se dejó una renovación otra vez pendiente',
  'agenda.created': 'Se agendó una instalación, reunión o visita',
  'agenda.updated': 'Se cambió algo de la agenda',
  'agenda.deleted': 'Se borró algo de la agenda',
  'agenda.feed_linked': 'Se creó el enlace de la agenda para Google Calendar',
  'agenda.feed_revoked': 'Se anuló el enlace de la agenda',
  'calendar.saved': 'Se guardó un día del calendario',
  'calendar.deleted': 'Se borró un día del calendario',
  'period.closed': 'Se cerró el mes',
  'period.reopened': 'Se reabrió el mes',
  'visit.created': 'Se registró una visita',
  'visit.checked_out': 'Se le dio salida a una visita',
  'visit.cancelled': 'Se canceló una visita',
  'invitation.issued': 'Se entregó una invitación',
  'invitation.personalized': 'Se personalizó una invitación',
  'invitation.background.updated': 'Se cambió el fondo de las invitaciones',
  'invitation_batch.created': 'Se creó un lote de invitaciones',
  'invitation_batch.appended': 'Se agregaron invitaciones a un lote',
  'invitation_batch.imported': 'Se importaron invitaciones a un lote',
  'invitation_batch.updated': 'Se actualizó un lote de invitaciones',
  'invitation_batch.archived': 'Se archivó un lote de invitaciones',
  'invitation_batch.unarchived': 'Se sacó del archivo un lote de invitaciones',
  'invitation_batch.delivery': 'Se anotó la entrega de invitaciones',
  'invitation_template.created': 'Se guardó una plantilla de invitación',
  'invitation_template.applied': 'Se aplicó una plantilla de invitación',
  'invitation_template.deleted': 'Se borró una plantilla de invitación',
  'blocklist.added': 'Se bloqueó un documento',
  'blocklist.removed': 'Se desbloqueó un documento',
  'settings.updated': 'Se cambió la configuración del gimnasio',
  'member.updated': 'Se cambió el acceso de un usuario',
  'pos.product.created': 'Se creó un producto',
  'pos.product.updated': 'Se actualizó un producto',
  'pos.stock.adjusted': 'Se corrigió el stock de un producto',
  'pos.plan.created': 'Se creó un plan',
  'pos.plan.updated': 'Se actualizó un plan',
  'pos.plan.replaced': 'Se le cambió el plan en curso a un socio',
  'pos.plan.start_fixed': 'Se corrigió la fecha de inicio del plan de un socio',
  'pos.sale.created': 'Se cobró una venta',
  'pos.sale.voided': 'Se anuló una venta',
  'pos.sale.method_fixed': 'Se corrigió la forma de cobro de una venta',
  'gym_session.corrected': 'Se corrigieron las horas de una visita',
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
  // Del gimnasio borrado ya no queda ficha: su identificador estable es lo unico que lo nombra.
  if (entry.action === 'gym.purged') return 'Gimnasio ' + id;
  if (entry.action.startsWith('sound.') || entry.action.startsWith('account.') || entry.action === 'session.revoked') return id;
  if (entry.action === 'calendar.saved' || entry.action === 'calendar.deleted') return id;
  return '';
}
