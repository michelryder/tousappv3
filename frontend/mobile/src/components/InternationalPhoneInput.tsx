import React, { useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, StyleProp, Text, TextInput, TextStyle, View } from 'react-native';
import { COUNTRY_CALLING_CODES } from '../data/countryCallingCodes';
import { ThemeColors } from '../theme';

interface InternationalPhoneInputProps {
  value: string;
  onChange: (value: string) => void;
  theme: ThemeColors;
  inputStyle: StyleProp<TextStyle>;
  placeholder?: string;
}

const COUNTRIES = COUNTRY_CALLING_CODES
  .map(([code, name, dialCode, flag]) => ({ code, name, dialCode, flag }))
  .sort((a, b) => a.name.localeCompare(b.name, 'en'));
type CountryCode = (typeof COUNTRIES)[number]['code'];

function detectCountry(value: string) {
  const digits = value.replace(/\D/g, '');
  return COUNTRIES.filter((country) => digits.startsWith(country.dialCode))
    .sort((a, b) => b.dialCode.length - a.dialCode.length)[0]
    || COUNTRIES.find((country) => country.code === 'AR')
    || COUNTRIES[0]!;
}

export function InternationalPhoneInput({ value, onChange, theme, inputStyle, placeholder = 'Número de teléfono' }: InternationalPhoneInputProps) {
  const [countryCode, setCountryCode] = useState<CountryCode>(() => detectCountry(value).code);
  const [countryPickerOpen, setCountryPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const countries = useMemo(() => COUNTRIES, []);
  const country = countries.find((item) => item.code === countryCode) || detectCountry(value);
  const digits = value.replace(/\D/g, '');
  const nationalNumber = digits.startsWith(country.dialCode) ? digits.slice(country.dialCode.length) : digits;
  const filteredCountries = countries.filter((item) =>
    `${item.name} ${item.code} ${item.dialCode}`.toLowerCase().includes(search.trim().toLowerCase()),
  );

  const selectCountry = (nextCode: CountryCode, nextDialCode: string) => {
    setCountryCode(nextCode);
    setCountryPickerOpen(false);
    setSearch('');
    onChange(`+${nextDialCode}${nationalNumber}`);
  };

  return (
    <>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`País y código telefónico: ${country.name}, más ${country.dialCode}`}
          onPress={() => setCountryPickerOpen(true)}
          style={{ minHeight: 48, minWidth: 104, paddingHorizontal: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>{country.flag} +{country.dialCode}⌄</Text>
        </Pressable>
        <TextInput
          style={[inputStyle, { flex: 1, minWidth: 0 }]}
          value={nationalNumber}
          onChangeText={(nextValue) => onChange(`+${country.dialCode}${nextValue.replace(/\D/g, '')}`)}
          keyboardType="phone-pad"
          autoComplete="tel-national"
          placeholder={placeholder}
          placeholderTextColor={theme.textMuted}
        />
      </View>

      <Modal visible={countryPickerOpen} animationType="slide" transparent onRequestClose={() => setCountryPickerOpen(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: '#0008' }}>
          <View style={{ maxHeight: '85%', minHeight: '60%', padding: 16, borderTopLeftRadius: 22, borderTopRightRadius: 22, backgroundColor: theme.surface }}>
            <Text style={{ color: theme.text, fontSize: 17, fontWeight: '700', marginBottom: 10 }}>Elegí país o región</Text>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Buscar país o código"
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              style={{ minHeight: 44, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, borderColor: theme.border, backgroundColor: theme.surfaceAlt, color: theme.text, marginBottom: 8 }}
            />
            <FlatList
              data={filteredCountries}
              keyExtractor={(item) => item.code}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => selectCountry(item.code, item.dialCode)}
                  style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, borderBottomWidth: 1, borderBottomColor: theme.border }}
                >
                  <Text style={{ color: theme.text, fontSize: 14 }}>{item.flag}  {item.name}  +{item.dialCode}</Text>
                </Pressable>
              )}
            />
          </View>
        </View>
      </Modal>
    </>
  );
}
