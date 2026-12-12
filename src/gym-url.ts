/** Quita solo `?gym=`: conserva el hash, que puede traer un enlace de invitación o de recuperación. */
export function dropGymParam() {
  const url = new URL(location.href);
  if (!url.searchParams.has('gym')) return;
  url.searchParams.delete('gym');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}
