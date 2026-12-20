/**
 * "Who can cover (AM)" for the Stations & codes page: the CLS, supervisors and MLTs who
 * usually work the shift and may be placed at each station (same rules as the server's
 * placement check, see availability.stationEligibility), and a plain supply check.
 *
 * Pure: no React / DOM imports.
 */
import { stationEligibility, type AvailabilityEmployee, type StationInfo } from './availability';
import { stationNeeds, type StationNeedsInput } from './stationNeeds';

export interface CoverageRow {
  stationId: number;
  cls: string[];
  supervisors: string[];
  mlt: string[];
  /** 'ok' | 'thin' | 'none' */
  supply: 'ok' | 'thin' | 'none';
  /** "OK · 6 can take the 1 CLS seat", "Thin · 2 people for 1 CLS seat every day" */
  supplyText: string;
}

export function stationCoverage(
  stations: (StationInfo & StationNeedsInput)[],
  employees: (AvailabilityEmployee & { is_active?: number })[],
  shift = 'am',
): CoverageRow[] {
  const people = employees
    .filter(e => e.is_active === undefined || e.is_active === 1)
    .filter(e => e.default_shift === shift || e.default_shift === 'floater')
    .sort((a, b) => a.name.localeCompare(b.name));
  const elig = new Map(people.map(e => [e.id, stationEligibility(e, stations)]));
  return stations.map(s => {
    const can = people.filter(e => elig.get(e.id)?.find(x => x.station.id === s.id)?.eligible);
    const cls = can.filter(e => e.role === 'cls').map(e => e.name);
    const supervisors = can.filter(e => e.role === 'admin').map(e => e.name);
    const mlt = can.filter(e => e.role === 'mlt').map(e => e.name);
    const need = stationNeeds(s, shift);
    const leads = cls.length + supervisors.length;
    const seats = `${need.cls} CLS seat${need.cls === 1 ? '' : 's'}`;
    let supply: CoverageRow['supply'];
    let supplyText: string;
    if (need.anyRole) {
      // Point of Care style: one person of either role
      const anyone = leads + mlt.length;
      const want = `${need.total} ${need.total === 1 ? 'seat' : 'seats'} (CLS or MLT)`;
      if (need.total === 0) { supply = 'ok'; supplyText = 'No minimum on this shift'; }
      else if (anyone === 0) { supply = 'none'; supplyText = s.is_active === 0 ? 'Turn it on, then add it to people’s station mix on their profiles' : `Nobody has ${s.name} in their station mix yet — add it on profiles`; }
      else if (anyone < need.total * 3) { supply = 'thin'; supplyText = `Thin · ${anyone} ${anyone === 1 ? 'person' : 'people'} for ${want}`; }
      else { supply = 'ok'; supplyText = `OK · ${anyone} can take the ${want}`; }
      return { stationId: s.id, cls, supervisors, mlt, supply, supplyText };
    }
    if (need.cls === 0) { supply = 'ok'; supplyText = 'No CLS minimum on this shift'; }
    else if (leads === 0) { supply = 'none'; supplyText = `Nobody can take the ${seats}`; }
    else if (leads < need.cls * 3) { supply = 'thin'; supplyText = `Thin · ${leads} ${leads === 1 ? 'person' : 'people'} for ${seats} — expect supervisors to cover`; }
    else { supply = 'ok'; supplyText = `OK · ${leads} can take the ${seats}`; }
    if (need.mlt > 0 && mlt.length === 0 && s.require_cls === 1) supplyText += ' · no MLT qualified, a CLS fills the MLT seat';
    return { stationId: s.id, cls, supervisors, mlt, supply, supplyText };
  });
}
