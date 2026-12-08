import { useState } from 'react';
import { Users } from 'lucide-react';
import { Skeleton } from './ui';

export type MemberCountGym = { id: string; name: string; member_count?: number | null };
export type MemberRow = { id: string; name: string; count: number; share: number; gyms: number };
export type MemberTotals = {
  /** Socios sumados de las sedes que respondieron. */
  total: number;
  /** Sedes contadas y sedes cuya base no pudo leerse. */
  counted: number;
  unavailable: number;
  rows: MemberRow[];
};

const number = (value: number) => value.toLocaleString('es-BO');
const share = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0);
const percent = (part: number, total: number) => share(part, total) + ' %';
/** Ancho de la barra: sin espacio, o el navegador descarta la medida. */
const width = (part: number, total: number) => share(part, total) + '%';

/**
 * Ordena las sedes de mayor a menor y pliega la cola en «Otras sedes»: una barra por gimnasio
 * deja de leerse cuando hay muchos, y lo que se pregunta aquí es quién tiene más.
 */
export function memberTotals(gyms: MemberCountGym[], top = 10): MemberTotals {
  const counted = gyms.filter((gym) => typeof gym.member_count === 'number') as (MemberCountGym & {
    member_count: number;
  })[];
  const total = counted.reduce((sum, gym) => sum + gym.member_count, 0);
  const ordered = [...counted].sort((a, b) => b.member_count - a.member_count || a.name.localeCompare(b.name, 'es'));
  const head = ordered.slice(0, top),
    tail = ordered.slice(top);
  const rows: MemberRow[] = head.map((gym) => ({
    id: gym.id,
    name: gym.name,
    count: gym.member_count,
    share: total ? gym.member_count / total : 0,
    gyms: 1,
  }));
  if (tail.length) {
    const rest = tail.reduce((sum, gym) => sum + gym.member_count, 0);
    rows.push({
      id: 'others',
      name: `Otras ${tail.length} sedes`,
      count: rest,
      share: total ? rest / total : 0,
      gyms: tail.length,
    });
  }
  return {
    total,
    counted: counted.length,
    unavailable: gyms.length - counted.length,
    rows,
  };
}

/**
 * Socios registrados en toda la plataforma. El número grande responde «cuántos hay» y las barras
 * «quién tiene más»; cada fila lleva su cifra escrita, así que la barra nunca es la única información.
 */
export default function PlatformMemberCharts({ gyms }: { gyms: MemberCountGym[] }) {
  const [active, setActive] = useState<string | null>(null);
  if (!gyms.length)
    return (
      <section className="panel platform-members-chart">
        <h2>Socios registrados</h2>
        <p className="helper">No hay gimnasios en esta vista.</p>
      </section>
    );
  if (gyms.every((gym) => gym.member_count === undefined))
    return (
      <section className="panel platform-members-chart">
        <h2>Socios registrados</h2>
        <Skeleton rows={3} label="Contando socios" />
      </section>
    );
  const { total, counted, unavailable, rows } = memberTotals(gyms);
  const largest = rows.reduce((top, row) => Math.max(top, row.count), 0);
  return (
    <section className="panel platform-members-chart">
      <header className="platform-members-head">
        <div>
          <h2>Socios registrados</h2>
          <p className="helper">
            Activos, inactivos y con plan vencido. No incluye personal ni socios eliminados.
            {unavailable > 0 && ` ${unavailable} ${unavailable === 1 ? 'sede no pudo leerse' : 'sedes no pudieron leerse'}.`}
          </p>
        </div>
        <p className="platform-members-total">
          <Users size={18} aria-hidden="true" />
          <strong>{number(total)}</strong>
          <small>
            en {number(counted)} {counted === 1 ? 'sede' : 'sedes'}
          </small>
        </p>
      </header>
      {total === 0 ? (
        <p className="helper">Todavía no hay socios registrados en ninguna sede.</p>
      ) : (
        <ol className="platform-members-bars" onMouseLeave={() => setActive(null)}>
          {rows.map((row) => (
            <li
              key={row.id}
              className={(active === row.id ? 'active ' : '') + (row.id === 'others' ? 'others' : '')}
              onMouseEnter={() => setActive(row.id)}
            >
              <span className="platform-members-name">{row.name}</span>
              <span className="platform-members-track" aria-hidden="true">
                <span className="platform-members-bar" style={{ inlineSize: width(row.count, largest) }} />
              </span>
              <strong className="platform-members-value">{number(row.count)}</strong>
              <em className="platform-members-share">{percent(row.count, total)}</em>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
