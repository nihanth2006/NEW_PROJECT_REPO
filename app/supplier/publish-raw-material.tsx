import React, { useEffect } from 'react';
import { useRouter } from 'expo-router';
import { View } from 'react-native';

// Legacy route kept for existing links. Publishing a raw material is the "Add ingredient" flow, which saves the
// listing through the Supplier Hub Edge Function (approved suppliers only).
export default function PublishRawMaterialScreen() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/supplier/newAddIngredient' as any);
  }, [router]);

  return <View style={{ flex: 1, backgroundColor: '#FFFDF7' }} />;
}
