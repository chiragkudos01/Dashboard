import React, { useEffect, useRef } from 'react';
import dashboardMarkup from './dashboard.html?raw';
import DashboardLayout from './DashboardLayout.jsx';
import { initializeDashboard } from '../jquery/dashboardController.js';
import '../css/main.scss';

export default function Dashboard({ user, onLogout, onUserUpdated }) {
  const containerRef = useRef(null);

  useEffect(() => {
    return initializeDashboard(containerRef.current);
  }, []);

  return (
    <DashboardLayout rootRef={containerRef} user={user} onLogout={onLogout} onUserUpdated={onUserUpdated}>
      <div dangerouslySetInnerHTML={{ __html: dashboardMarkup }} />
    </DashboardLayout>
  );
}
