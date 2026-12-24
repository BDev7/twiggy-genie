import type { Meta } from '../api';

export interface ProfileDraft {
  diet: string;
  allergens: string[];
  city: string;
  locality: string;
  address_line: string;
  budget: string;
}

const DIET_LABEL: Record<string, string> = { veg: 'Veg', jain: 'Jain', eggetarian: 'Eggetarian', nonveg: 'Non-veg' };
const ALLERGEN_LABEL: Record<string, string> = { tree_nut: 'tree nuts', peanut: 'peanuts', shellfish: 'shellfish', dairy: 'dairy', gluten: 'gluten', soy: 'soy', egg: 'egg' };

export function ProfileFields({ meta, value, onChange }: { meta: Meta; value: ProfileDraft; onChange: (v: ProfileDraft) => void }) {
  const set = (patch: Partial<ProfileDraft>) => onChange({ ...value, ...patch });
  return (
    <>
      <div className="field">
        <label>Diet</label>
        <div className="seg">
          {meta.diets.map((d) => (
            <button type="button" key={d} className={value.diet === d ? 'on' : ''} onClick={() => set({ diet: d })}>
              {DIET_LABEL[d] ?? d}
            </button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Allergies</label>
        <div className="chips">
          {meta.allergens.map((a) => {
            const on = value.allergens.includes(a);
            return (
              <button type="button" key={a} className={`chip ${on ? 'on' : ''}`} onClick={() => set({ allergens: on ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] })}>
                {on ? '✕ ' : ''}
                {ALLERGEN_LABEL[a] ?? a}
              </button>
            );
          })}
        </div>
      </div>
      <div className="row2">
        <div className="field">
          <label>City</label>
          <select value={value.city} onChange={(e) => set({ city: e.target.value, locality: 'City centre' })}>
            {meta.cities.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Area</label>
          <select value={value.locality} onChange={(e) => set({ locality: e.target.value })}>
            {(meta.localities[value.city] ?? []).map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="row2">
        <div className="field">
          <label>Address line</label>
          <input value={value.address_line} placeholder="Flat 4B, 12th Main" onChange={(e) => set({ address_line: e.target.value })} />
        </div>
        <div className="field">
          <label>Default budget (₹)</label>
          <input inputMode="numeric" value={value.budget} placeholder="e.g. 500" onChange={(e) => set({ budget: e.target.value.replace(/\D/g, '') })} />
        </div>
      </div>
    </>
  );
}

export function draftToPayload(d: ProfileDraft) {
  return {
    diet: d.diet,
    allergens: d.allergens,
    city: d.city,
    locality: d.locality,
    ...(d.address_line.trim().length >= 3 ? { address_line: `${d.address_line.trim()}, ${d.locality}, ${d.city}` } : {}),
    budget: d.budget ? Number(d.budget) : null,
  };
}
