import { useMemo, useState } from 'react';
import { COUNTRY_CALLING_CODES } from '../data/countryCallingCodes';

interface InternationalPhoneInputProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
  autoComplete?: string;
  disabled?: boolean;
}

const regionNames = new Intl.DisplayNames(['es'], { type: 'region' });
const COUNTRIES = COUNTRY_CALLING_CODES
  .map(([code, countryName, dialCode, flag]) => ({
    code,
    dialCode,
    flag,
    name: regionNames.of(code) || countryName,
  }))
  .sort((a, b) => a.name.localeCompare(b.name, 'es'));

function detectCountry(value: string) {
  const digits = value.replace(/\D/g, '');
  return COUNTRIES.filter((country) => digits.startsWith(country.dialCode))
    .sort((a, b) => b.dialCode.length - a.dialCode.length)[0]
    || COUNTRIES.find((country) => country.code === 'AR')
    || COUNTRIES[0]!;
}

export function InternationalPhoneInput({
  value,
  onChange,
  className,
  placeholder = 'Número sin código de país',
  autoComplete = 'tel-national',
  disabled,
}: InternationalPhoneInputProps) {
  const [countryCode, setCountryCode] = useState(() => detectCountry(value).code);
  const countries = useMemo(() => COUNTRIES, []);
  const country = countries.find((item) => item.code === countryCode) || detectCountry(value);
  const digits = value.replace(/\D/g, '');
  const nationalNumber = digits.startsWith(country.dialCode)
    ? digits.slice(country.dialCode.length)
    : digits;

  const updateCountry = (nextCode: string) => {
    const nextCountry = countries.find((item) => item.code === nextCode);
    if (!nextCountry) return;
    setCountryCode(nextCountry.code);
    onChange(`+${nextCountry.dialCode}${nationalNumber}`);
  };

  return (
    <div className="flex gap-2">
      <label className="sr-only" htmlFor="international-phone-country">País y código telefónico</label>
      <select
        id="international-phone-country"
        aria-label="País y código telefónico"
        value={country.code}
        disabled={disabled}
        onChange={(event) => updateCountry(event.target.value)}
        className="max-w-[46%] min-h-[44px] px-2.5 rounded-xl bg-[#F6F5FB] dark:bg-[#1B1929] border border-[#E2DFEE] dark:border-[#2C2842] text-sm outline-none focus:border-[#5B3DF5] disabled:opacity-60"
      >
        {countries.map((item) => (
          <option key={item.code} value={item.code}>{item.flag} {item.name} (+{item.dialCode})</option>
        ))}
      </select>
      <input
        type="tel"
        autoComplete={autoComplete}
        inputMode="tel"
        value={nationalNumber}
        disabled={disabled}
        onChange={(event) => onChange(`+${country.dialCode}${event.target.value.replace(/\D/g, '')}`)}
        placeholder={placeholder}
        className={className || 'min-w-0 flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#F6F5FB] dark:bg-[#1B1929] border border-[#E2DFEE] dark:border-[#2C2842] text-sm tabular-nums outline-none focus:border-[#5B3DF5] disabled:opacity-60'}
      />
    </div>
  );
}
