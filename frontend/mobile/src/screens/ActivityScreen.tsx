import React from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { ThemeColors } from '../theme';
import { ActivityItem, formatARS } from '../types';

interface ActivityScreenProps {
  theme: ThemeColors;
  activity: ActivityItem[];
  isMerchant: boolean;
  onUpdateStatus: (activityId: string, status: string) => void;
  onReceivePayment: (activityId: string, paymentType: 'deposit' | 'full') => void;
}

export function ActivityScreen({ theme, activity, isMerchant, onUpdateStatus, onReceivePayment }: ActivityScreenProps) {
  const sales = activity.filter((item) => item.direction === 'venta');
  const visibleActivity = isMerchant ? sales : activity.filter((item) => item.direction === 'compra');
  const totalAmount = visibleActivity.reduce((acc, item) => acc + (item.amount || 0), 0);

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <Text style={[styles.headerTitle, { color: theme.text }]}>Actividad</Text>

      <View
        style={[
          styles.summaryCard,
          { backgroundColor: theme.primary },
        ]}
      >
        <Text style={styles.summaryLabel}>{isMerchant ? 'Resumen de ventas del comercio' : 'Resumen de tus compras'}</Text>
        <Text style={styles.summaryValue}>{formatARS(totalAmount)}</Text>
        <Text style={styles.summarySub}>{visibleActivity.length} movimiento(s) registrados</Text>
      </View>

      <FlatList
        data={visibleActivity}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: theme.textMuted }]}>
            Todavía no tenés pedidos ni turnos.
          </Text>
        }
        renderItem={({ item }) => (
          <View
            style={[
              styles.card,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <View style={styles.rowBetween}>
              <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
                {item.title}
              </Text>
              <Text style={[styles.amount, { color: theme.text }]}>
                {formatARS(item.amount)}
              </Text>
            </View>
            <Text style={{ fontSize: 12, color: theme.textMuted, marginTop: 2 }}>
              {item.businessName} · {item.createdAt}
            </Text>
            {(item.paymentNotified || item.depositReceived || item.paymentReceived || item.receiptFileName) && (
              <Text style={{ fontSize: 12, color: item.paymentNotified ? theme.warning : theme.success, marginTop: 8, fontWeight: '600' }}>
                {item.paymentNotified
                  ? `El cliente avisó una transferencia${item.paymentMethodLabel ? ` (${item.paymentMethodLabel})` : ''}`
                  : item.paymentReceived
                    ? 'Pago completo recibido'
                    : item.depositReceived
                      ? 'Seña recibida'
                      : 'Comprobante adjunto'}
                {item.receiptFileName ? ` · ${item.receiptFileName}` : ''}
              </Text>
            )}
            <View style={styles.rowBetween}>
              <Text style={{ fontSize: 12, color: theme.textMuted, flex: 1, marginTop: 6 }}>
                {item.detail}
              </Text>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: '700',
                    color: theme.primary,
                    marginTop: 6,
                  }}
                >
                  {item.status}
                </Text>
                {isMerchant && item.direction === 'venta' && item.paymentNotified && !item.paymentReceived && (
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {item.depositAmount && item.depositAmount < item.amount && !item.depositReceived && (
                      <Text onPress={() => onReceivePayment(item.id, 'deposit')} style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}>Recibir seña</Text>
                    )}
                    <Text onPress={() => onReceivePayment(item.id, 'full')} style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}>Recibir pago completo</Text>
                  </View>
                )}
                {isMerchant && item.direction === 'venta' && item.status === 'Pendiente' && (
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    <Text onPress={() => onUpdateStatus(item.id, 'Rechazado')} style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>Rechazar</Text>
                  </View>
                )}
                {isMerchant && item.direction === 'venta' && item.status === 'Aceptado' && (
                  <Text onPress={() => onUpdateStatus(item.id, 'En proceso')} style={{ color: theme.primary, fontSize: 12, fontWeight: '700' }}>{item.kind === 'turno' ? 'Iniciar servicio' : 'Pasar a en proceso'}</Text>
                )}
                {isMerchant && item.direction === 'venta' && item.status === 'En proceso' && (
                  <Text onPress={() => onUpdateStatus(item.id, 'Entregado')} style={{ color: theme.success, fontSize: 12, fontWeight: '700' }}>{item.kind === 'turno' ? 'Marcar servicio realizado' : 'Marcar entregado'}</Text>
                )}
              </View>
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerTitle: { fontSize: 24, fontWeight: '800', paddingHorizontal: 16, paddingTop: 14 },
  summaryCard: { margin: 16, borderRadius: 20, padding: 18, gap: 4 },
  summaryLabel: { color: '#EDE9FE', fontSize: 12, fontWeight: '600' },
  summaryValue: { color: '#FFFFFF', fontSize: 26, fontWeight: '800' },
  summarySub: { color: '#DDD6FE', fontSize: 12 },
  list: { paddingHorizontal: 16, paddingBottom: 24, gap: 10 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { fontSize: 15, fontWeight: '700', flex: 1 },
  amount: { fontSize: 14, fontWeight: '800' },
  empty: { textAlign: 'center', marginTop: 32, fontSize: 14 },
});
