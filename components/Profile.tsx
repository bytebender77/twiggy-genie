'use client';

import { useState } from 'react';
import { CITY_NAMES } from '@/lib/core/geo';
import { ALLERGENS, DIETS, type Allergen, type Diet } from '@/lib/core/guardrails';
import { api, type User } from './api';
import { allergenName, DIET_TEXT } from './CartPanel';
import { Dialog } from './Dialog';

export interface ProfileForm { name: string; address: string; city: string; diet: Diet; allergens: Allergen[]; budget: number | null; lat?: number; lng?: number }

export const emptyProfile: ProfileForm = { name: '', address: '', city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500 };

export function FoodFields({ value, onChange }: { value: ProfileForm; onChange: (v: ProfileForm) => void }) {
  const toggle = (a: Allergen) =>
    onChange({ ...value, allergens: value.allergens.includes(a) ? value.allergens.filter((x) => x !== a) : [...value.allergens, a] });
  return (
    <>
      <fieldset>
        <legend>Diet</legend>
        {DIETS.map((d) => (
          <label key={d} className="chip"><input type="radio" name="diet" checked={value.diet === d} onChange={() => onChange({ ...value, diet: d })} />{DIET_TEXT[d]}</label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Allergies</legend>
        {ALLERGENS.map((a) => (
          <label key={a} className="chip"><input type="checkbox" checked={value.allergens.includes(a)} onChange={() => toggle(a)} />{allergenName(a)}</label>
        ))}
      </fieldset>
      <div className="pair">
        <label>City
          <select value={value.city} onChange={(e) => onChange({ ...value, city: e.target.value, lat: undefined, lng: undefined })}>
            {CITY_NAMES.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label>Budget per order (₹)
          <input type="number" min={1} max={100000} value={value.budget ?? ''} placeholder="No limit" onChange={(e) => onChange({ ...value, budget: e.target.value ? Number(e.target.value) : null })} />
        </label>
      </div>
    </>
  );
}

export function ContactFields({ value, onChange }: { value: ProfileForm; onChange: (v: ProfileForm) => void }) {
  const [note, setNote] = useState('');
  const locate = () => {
    setNote('Finding you…');
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => { onChange({ ...value, lat: coords.latitude, lng: coords.longitude }); setNote('Location added. Delivery times will be exact.'); },
      () => setNote(`Could not get your location, so times are measured from the centre of ${value.city}.`),
    );
  };
  return (
    <>
      <label>Name<input required maxLength={60} autoComplete="name" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} /></label>
      <label>Delivery address<input required minLength={3} maxLength={200} autoComplete="street-address" value={value.address} onChange={(e) => onChange({ ...value, address: e.target.value })} /></label>
      <p className="hint"><button type="button" className="link" onClick={locate}>Use my location for delivery times</button> {note}</p>
    </>
  );
}

export function ProfileDialog({ user, onClose, onSaved }: { user: User; onClose: () => void; onSaved: (u: User) => void }) {
  const [form, setForm] = useState<ProfileForm>(user);
  const [error, setError] = useState('');
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    api<{ user: User }>('/api/profile', 'PUT', form).then((r) => onSaved(r.user), (err: Error) => setError(err.message));
  };
  return (
    <Dialog title="Your profile" onClose={onClose}>
      <form onSubmit={save}>
        <ContactFields value={form} onChange={setForm} />
        <FoodFields value={form} onChange={setForm} />
        {error && <p className="warn" role="alert">{error}</p>}
        <button className="primary">Save profile</button>
      </form>
    </Dialog>
  );
}
