import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useColorScheme,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ClipboardList, MessageCircle, Search, Settings } from 'lucide-react-native';
import { getStoredToken, mobileApi, normalizeMobileActivity, saveStoredToken } from './src/api';
import { DARK_THEME, LIGHT_THEME } from './src/theme';
import {
  ActivityItem,
  Business,
  ChatThread,
  MobileTab,
  Product,
  UserSession,
} from './src/types';
import { AuthScreen } from './src/screens/AuthScreen';
import { ChatsScreen } from './src/screens/ChatsScreen';
import { SearchScreen } from './src/screens/SearchScreen';
import { ActivityScreen } from './src/screens/ActivityScreen';
import { SettingsScreen } from './src/screens/SettingsScreen';
import {
  connectRealtimeSocket,
  disconnectRealtimeSocket,
} from './src/services/socket';

function nowShort(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function App() {
  const systemScheme = useColorScheme();
  const [darkMode, setDarkMode] = useState(systemScheme === 'dark');
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState<UserSession | null>(null);
  const [tab, setTab] = useState<MobileTab>('chats');
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [chats, setChats] = useState<ChatThread[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);

  const theme = darkMode ? DARK_THEME : LIGHT_THEME;

  const hydrate = async () => {
    setLoading(true);
    const savedToken = await getStoredToken();
    if (savedToken) {
      const meRes = await mobileApi.me();
      if (meRes.ok && meRes.data?.user) {
        setUser(meRes.data.user);
      } else if (meRes.status === 401) {
        await saveStoredToken(null);
        setUser(null);
      }
    }
    const res = await mobileApi.bootstrap();
    if (res.ok) {
      setBusinesses(res.data.businesses || []);
      setChats(res.data.chats || []);
      setActivity(res.data.activity || []);
    }
    setLoading(false);
  };

  useEffect(() => {
    hydrate();
  }, []);

  useEffect(() => {
    if (!user) {
      disconnectRealtimeSocket();
      return;
    }
    let disposed = false;
    let removeHandler: (() => void) | undefined;
    connectRealtimeSocket().then((socket) => {
      if (!socket || disposed) return;
      const onMessage = (event: {
        chatId: string;
        message: {
          id: string;
          clientTempId?: string;
          senderId?: string;
          senderName?: string;
          text: string;
          timestamp: string;
        };
      }) => {
        setChats((current) => current.map((chat) => {
          if (chat.id !== event.chatId) return chat;
          if (chat.messages.some((item) => item.id === event.message.id)) return chat;
          return {
            ...chat,
            lastTimestamp: event.message.timestamp,
            messages: [...chat.messages, {
              ...event.message,
              sender: event.message.senderId === user.id ? 'user' : 'business',
            senderName: event.message.senderName || (event.message.senderId === user.id ? user.name : chat.businessName),
            }],
          };
        }));
      };
      socket.on('chat:message', onMessage);
      removeHandler = () => socket.off('chat:message', onMessage);
    }).catch(() => {});

    return () => {
      disposed = true;
      removeHandler?.();
      disconnectRealtimeSocket();
    };
  }, [user?.id]);

  // Debounced sync to backend when authenticated
  useEffect(() => {
    if (!user) return;
    const timer = setTimeout(() => {
      mobileApi.syncWorkspace({ businesses, chats, activity }).catch(() => {});
    }, 600);
    return () => clearTimeout(timer);
  }, [user, businesses, chats, activity]);

  // Pull persisted conversations as a fallback for missed socket events or reconnects.
  useEffect(() => {
    if (!user) return;
    let active = true;
    const refreshChats = async () => {
      const result = await mobileApi.bootstrap();
      if (active && result.ok) setChats(result.data.chats || []);
    };
    const timer = setInterval(() => { void refreshChats(); }, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [user?.id]);

  useEffect(() => {
    if (user?.accountType !== 'Comercio') return;
    let active = true;
    const refreshSales = async () => {
      const result = await mobileApi.bootstrap();
      if (!active || !result.ok) return;
      const sales = result.data.activity.filter((item) => item.direction === 'venta');
      setActivity((current) => [...sales, ...current.filter((item) => item.direction !== 'venta')]);
    };
    const timer = setInterval(() => { void refreshSales(); }, 4000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [user?.accountType]);

  const myBusiness = useMemo(
    () => (user?.accountType === 'Comercio' && user.businessId
      ? businesses.find((business) => business.id === user.businessId) ?? null
      : null),
    [businesses, user],
  );

  const handleSendMessage = (chatId: string, text: string) => {
    const clientTempId = `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    void mobileApi.sendChatMessage(chatId, text, clientTempId).then((response) => {
      if (!response.ok || !response.data.message) return;
      const message = response.data.message;
      setChats((current) => current.map((chat) => {
        if (chat.id !== chatId || chat.messages.some((item) => item.id === message.id)) return chat;
        return {
          ...chat,
          lastTimestamp: message.timestamp || nowShort(),
          messages: [...chat.messages, {
            ...message,
            text: message.text || text,
            timestamp: message.timestamp || nowShort(),
            sender: 'user',
            senderName: message.senderName || user?.name || 'Yo',
          }],
        };
      }));
    }).catch(() => {});
  };

  const handleStartChat = async (business: Business) => {
    const response = await mobileApi.createChat(business.id);
    if (!response.ok || !response.data.chat) return;
    const raw = response.data.chat;
    const newChat: ChatThread = {
      id: raw.id,
      businessId: raw.businessId || business.id,
      businessName: raw.businessName || business.name,
      businessRubro: raw.businessRubro || business.rubro,
      lastTimestamp: raw.lastTimestamp || '',
      unread: 0,
      messages: [],
    };
    setChats((current) => current.some((chat) => chat.id === newChat.id) ? current : [newChat, ...current]);
    setTab('chats');
  };

  const handleOrderProduct = async (business: Business, product: Product) => {
    const response = await mobileApi.createOrder({
      kind: 'pedido',
      businessId: business.id,
      items: [{ productId: product.id, quantity: 1 }],
    });
    if (!response.ok || !response.data.purchase) return;
    const newItem = normalizeMobileActivity(response.data.purchase);
    setActivity((prev) => [newItem, ...prev]);
    setTab('actividad');
  };

  const handleAddProduct = (product: Omit<Product, 'id' | 'businessId'>) => {
    if (!myBusiness || !user?.businessId || myBusiness.id !== user.businessId) return;
    const created: Product = {
      ...product,
      id: `prod-${Date.now()}`,
      businessId: myBusiness.id,
    };
    setBusinesses((prev) =>
      prev.map((b) =>
        b.id === myBusiness.id ? { ...b, products: [created, ...b.products] } : b,
      ),
    );
  };

  const handleUpdateProduct = (productId: string, product: Omit<Product, 'id' | 'businessId'>) => {
    if (!myBusiness || !user?.businessId || myBusiness.id !== user.businessId) return;
    setBusinesses((prev) => prev.map((business) =>
      business.id === myBusiness.id
        ? { ...business, products: business.products.map((current) => current.id === productId ? { ...current, ...product } : current) }
        : business,
    ));
  };

  const handleDeleteProduct = (productId: string) => {
    if (!myBusiness || !user?.businessId || myBusiness.id !== user.businessId) return;
    setBusinesses((prev) => prev.map((business) =>
      business.id === myBusiness.id
        ? { ...business, products: business.products.filter((product) => product.id !== productId) }
        : business,
    ));
  };

  const handleBulkImportProducts = (rows: Omit<Product, 'id' | 'businessId'>[]) => {
    if (!myBusiness || !user?.businessId || myBusiness.id !== user.businessId) return;
    const created = rows.map((r, i) => ({
      ...r,
      id: `bulk-${Date.now()}-${i}`,
      businessId: myBusiness.id,
    }));
    setBusinesses((prev) =>
      prev.map((b) =>
        b.id === myBusiness.id ? { ...b, products: [...created, ...b.products] } : b,
      ),
    );
  };

  const handleChangePassword = async (
    currentPassword: string,
    newPassword: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const res = await mobileApi.changePassword(currentPassword, newPassword);
    if (!res.ok || !res.data?.token) {
      return { ok: false, error: res.error || 'No se pudo actualizar la contraseña.' };
    }
    await saveStoredToken(res.data.token);
    return { ok: true };
  };

  const handleLogoutAll = async () => {
    await mobileApi.logoutAll().catch(() => {});
    await saveStoredToken(null);
    setUser(null);
  };

  const handleSignOut = async () => {
    await mobileApi.logout().catch(() => {});
    await saveStoredToken(null);
    setUser(null);
  };

  if (loading) {
    return (
      <SafeAreaProvider>
        <SafeAreaView style={[styles.center, { backgroundColor: theme.bg }]}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={{ marginTop: 12, color: theme.textMuted, fontSize: 13 }}>
            Conectando con tousapp.com.ar...
          </Text>
        </SafeAreaView>
      </SafeAreaProvider>
    );
  }

  if (!user) {
    return (
      <SafeAreaProvider>
        <StatusBar style={darkMode ? 'light' : 'dark'} />
        <AuthScreen
          theme={theme}
          businesses={businesses}
          onAuthenticated={(loggedUser, createdBusiness) => {
            if (createdBusiness) {
              setBusinesses((prev) => [createdBusiness, ...prev]);
            }
            setUser(loggedUser);
            hydrate();
          }}
        />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={darkMode ? 'light' : 'dark'} />
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]} edges={['top', 'bottom']}>
        <View style={styles.content}>
          {tab === 'chats' && (
            <ChatsScreen theme={theme} chats={chats} onSendMessage={handleSendMessage} />
          )}
          {tab === 'buscar' && (
            <SearchScreen
              theme={theme}
              businesses={businesses}
              onOrderProduct={handleOrderProduct}
              onStartChat={handleStartChat}
            />
          )}
          {tab === 'actividad' && (
            <ActivityScreen
              theme={theme}
              activity={activity}
              isMerchant={user.accountType === 'Comercio' && Boolean(user.businessId)}
              onUpdateStatus={(activityId, status) =>
                setActivity((current) => current.map((item) => item.id === activityId ? { ...item, status } : item))
              }
              onReceivePayment={(activityId, paymentType) =>
                setActivity((current) => current.map((item) => item.id === activityId
                  ? {
                      ...item,
                      status: 'Aceptado',
                      paymentNotified: false,
                      depositReceived: item.depositReceived || paymentType === 'deposit' || paymentType === 'full',
                      paymentReceived: item.paymentReceived || paymentType === 'full',
                    }
                  : item))
              }
            />
          )}
          {tab === 'ajustes' && (
            <SettingsScreen
              theme={theme}
              darkMode={darkMode}
              onToggleDarkMode={() => setDarkMode((v) => !v)}
              user={user}
              myBusiness={myBusiness}
              onAddProduct={handleAddProduct}
              onUpdateProduct={handleUpdateProduct}
              onDeleteProduct={handleDeleteProduct}
              onBulkImportProducts={handleBulkImportProducts}
              onChangePassword={handleChangePassword}
              onUserUpdated={(updated) => setUser(updated)}
              onLogoutAll={handleLogoutAll}
              onSignOut={handleSignOut}
            />
          )}
        </View>

        <View
          style={[
            styles.tabBar,
            { backgroundColor: theme.surface, borderTopColor: theme.border },
          ]}
        >
          {(
            [
              { id: 'chats', label: 'Chats', Icon: MessageCircle },
              { id: 'buscar', label: 'Buscar', Icon: Search },
              { id: 'actividad', label: 'Actividad', Icon: ClipboardList },
              { id: 'ajustes', label: 'Ajustes', Icon: Settings },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <TouchableOpacity key={id} onPress={() => setTab(id)} style={styles.tabBtn}>
                <Icon size={21} color={active ? theme.primary : theme.textMuted} />
                <Text
                  style={{
                    fontSize: 11,
                    fontWeight: active ? '700' : '500',
                    color: active ? theme.primary : theme.textMuted,
                  }}
                >
                  {label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingTop: 8,
    paddingBottom: 8,
  },
  tabBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
});
