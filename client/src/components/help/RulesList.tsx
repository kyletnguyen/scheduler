import { format } from 'date-fns';
import { Link } from 'react-router-dom';
import { useRules, useSettings } from '../../hooks/usePolicy';
import { groupRules, visibleRules } from '../../utils/rulesChecklist';
import { policySentence } from '../../utils/policy';
import { infoBox } from '../layout/styles';

const LAB_CHOICE = '/stations#weekend-staffing';

/** Plain list of the rules Auto-Generate follows (GET /api/rules): for reading, not grading. */
export default function RulesList() {
  const rules = useRules(format(new Date(), 'yyyy-MM'));
  const settings = useSettings();
  if (rules.isLoading) return <p>Loading the rules…</p>;
  if (rules.isError || !rules.data) return <p>Couldn’t load the rules from the server.</p>;
  const groups = groupRules(visibleRules(rules.data.rules, false));
  return (
    <>
      <p>Auto-Generate follows these rules when it builds a month. If a month can’t meet one, it shows up under Issues on the Schedule page.</p>
      <p className={`mt-2 ${infoBox}`}>
        Rules marked <span className="font-bold text-[#163aa3]">Lab choice</span> follow your answers under{' '}
        <Link to={LAB_CHOICE} className="font-semibold text-[#1f4fd6] underline">Stations &amp; codes → Weekend staffing</Link>.
      </p>
      <div className="grid md:grid-cols-2 gap-x-8 gap-y-[18px] mt-3">
        {groups.map(g => (
          <div key={g.category}>
            <h3 className="m-0 mb-1.5 text-sm font-bold text-[#111418]">{g.category}</h3>
            <ul className="list-disc pl-[18px] m-0 flex flex-col gap-1 text-[#3b4450]">
              {g.rules.map(r => {
                const choice = r.policyKey === 'mlt_alone_weekend_hema_chem' || r.policyKey === 'supervisor_weekend_rotation';
                const text = choice ? policySentence(r.policyKey!, settings.data?.[r.policyKey as keyof typeof settings.data] ?? r.policyValue) ?? r.title : r.title;
                return (
                  <li key={r.id}>
                    {text}
                    {choice && (
                      <Link to={LAB_CHOICE} className="inline-flex items-center h-[22px] px-2 ml-1.5 rounded-full bg-[#eef2fd] text-[#163aa3] text-xs font-bold no-underline align-middle">Lab choice</Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      <p className="text-[13px] text-[#4a525d] mt-4">Holidays (✱) and the ATTEST band are only labels on the sheet. They don’t change who works.</p>
    </>
  );
}
