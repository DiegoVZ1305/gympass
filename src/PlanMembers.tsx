import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Download } from './icons';
import { accessDaysLabel, type PlanMembersReport } from '../lib/pos-types';
import { api } from './api';
import { planMembersCsv } from './pos-report-export';
import { Skeleton } from './ui';

const day = (value: string) => value.split('-').reverse().join('/');

/** Cuántos socios tiene hoy cada plan y quiénes son. */
export default function PlanMembers() {
  const [report, setReport] = useState<PlanMembersReport | null>(null),
    [error, setError] = useState(''),
    [revision, setRevision] = useState(0),
    [expanded, setExpanded] = useState<string[]>([]);
  useEffect(() => {
    const refresh = (event?: Event) => {
      const topics = (event as CustomEvent | undefined)?.detail?.topics as string[] | undefined;
      if (!topics || topics.some((topic) => ['people', 'pos', 'access', 'time'].includes(topic)))
        setRevision((value) => value + 1);
    };
    window.addEventListener('data-reloaded', refresh);
    return () => window.removeEventListener('data-reloaded', refresh);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api<PlanMembersReport>('pos/plan-members', 'GET', undefined, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setReport(value);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError((reason as Error).message);
      });
    return () => controller.abort();
  }, [revision]);
  function exportCsv() {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([planMembersCsv(report)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `socios-por-plan-${report.date}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      {error && (
        <div role="alert" className="error-message">
          {error}{' '}
          <button className="btn secondary" onClick={() => setRevision((value) => value + 1)}>
            Reintentar
          </button>
        </div>
      )}
      {!report && !error && <Skeleton />}
      {report && (
        <div className="pos-report-body">
          <div className="plan-members-heading">
            <p>
              <strong>{report.total}</strong> {report.total === 1 ? 'socio' : 'socios'} con plan vigente al{' '}
              {day(report.date)}
            </p>
            <button className="btn secondary" disabled={!report.total} onClick={exportCsv}>
              <Download size={16} aria-hidden="true" /> Descargar CSV
            </button>
          </div>
          {!report.plans.length ? (
            <p className="helper">Todavía no hay planes en el catálogo.</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Plan</th>
                    <th>Días de ingreso</th>
                    <th className="num">Socios activos</th>
                  </tr>
                </thead>
                <tbody>
                  {report.plans.flatMap((plan) => {
                    const open = expanded.includes(plan.id);
                    return [
                      <tr key={plan.id}>
                        <td>
                          {plan.members.length ? (
                            <button
                              type="button"
                              className="pos-report-toggle"
                              aria-expanded={open}
                              aria-label={(open ? 'Ocultar' : 'Ver') + ' los socios de ' + plan.name}
                              onClick={() =>
                                setExpanded((current) =>
                                  current.includes(plan.id)
                                    ? current.filter((id) => id !== plan.id)
                                    : [...current, plan.id],
                                )
                              }
                            >
                              {open ? (
                                <ChevronDown size={15} aria-hidden="true" />
                              ) : (
                                <ChevronRight size={15} aria-hidden="true" />
                              )}
                              {plan.name}
                            </button>
                          ) : (
                            plan.name
                          )}
                          {!plan.active && <small> · Inactivo</small>}
                        </td>
                        <td>{accessDaysLabel(plan.access_days)}</td>
                        <td className="num">{plan.members.length}</td>
                      </tr>,
                      ...(open
                        ? [
                            <tr className="pos-report-detail" key={plan.id + ':socios'}>
                              <td colSpan={3}>
                                <ul className="plan-members-list">
                                  {plan.members.map((member, index) => (
                                    <li key={member.person_id + ':' + index}>
                                      <strong>{member.name}</strong>
                                      <span>{member.document}</span>
                                      <small>
                                        {member.valid_until ? 'Hasta el ' + day(member.valid_until) : 'Sin vencimiento'}
                                        {member.sessions_remaining !== null &&
                                          ` · ${member.sessions_remaining} sesiones disponibles`}
                                        {member.access_days !== plan.access_days &&
                                          ` · ${accessDaysLabel(member.access_days)}`}
                                      </small>
                                    </li>
                                  ))}
                                </ul>
                              </td>
                            </tr>,
                          ]
                        : []),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="helper">
            Cuenta a los socios que hoy tienen el plan en curso. No incluye suspendidos, sesiones agotadas ni
            renovaciones que todavía no empiezan.
          </p>
        </div>
      )}
    </>
  );
}
