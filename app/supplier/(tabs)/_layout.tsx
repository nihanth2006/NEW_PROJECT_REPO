import React, { useEffect, useState } from 'react';
import { Tabs } from 'expo-router';
import { BottomTabBar } from '@/components/navigation/BottomTabBar';
import { newSupplierOpsService } from '@/services/newSupplierOpsService';
import { classifySupplierOrder } from '@/services/newSupplierOpsRules';

export default function SupplierTabsLayout() {
  // Badge = real purchase orders still in the NEW bucket (read from Supabase; no local/mock orders).
  const [newOrderCount, setNewOrderCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const refresh = async () => {
      const r = await newSupplierOpsService.listPurchaseOrders();
      if (alive && r.ok) setNewOrderCount(r.data.filter((p) => classifySupplierOrder(p) === 'NEW').length);
    };
    void refresh();
    const t = setInterval(refresh, 60000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  return (
    <Tabs
      screenOptions={{ headerShown: false }}
      tabBar={(props) => (
        <BottomTabBar
          {...props}
          iconMap={{
            index: { icon: 'home-outline', activeIcon: 'home' },
            orders: {
              icon: 'clipboard-outline',
              activeIcon: 'clipboard',
              badgeCount: newOrderCount,
            },
            deliveries: { icon: 'car-outline', activeIcon: 'car' },
            more: { icon: 'ellipsis-horizontal', activeIcon: 'ellipsis-horizontal' },
          }}
        />
      )}
    >
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="orders" options={{ title: 'Orders' }} />
      <Tabs.Screen name="deliveries" options={{ title: 'Deliveries' }} />
      <Tabs.Screen name="more" options={{ title: 'More' }} />
    </Tabs>
  );
}
