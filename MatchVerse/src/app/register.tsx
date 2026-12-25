import { Redirect } from 'expo-router';
import React from 'react';

export default function RegisterRedirect() {
  return <Redirect href="/auth?mode=register" />;
}
