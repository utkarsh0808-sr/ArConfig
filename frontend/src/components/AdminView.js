import React, { useEffect, useState } from "react";
import axios from "axios";

/**
 * Admin dashboard: approve / decline / activate / deactivate users and approve
 * or revoke their devices from inside ArConfig (no Firebase console needed).
 */

const STATUS_CLASS = { ACTIVE: "status-ok", PENDING: "", DEACTIVATED: "status-fail", DECLINED: "status-fail" };

function formatDate(value) {
  return value ? new Date(value).toLocaleString() : "-";
}

export default function AdminView({ currentEmail, addLog }) {
  const [users, setUsers] = useState([]);
  const [filter, setFilter] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const response = await axios.get("/api/admin/users");
      setUsers(response.data.users || []);
    } catch (error) {
      setMessage({ type: "error", text: error.response?.data?.error || error.message });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const act = async (label, request) => {
    setLoading(true);
    setMessage(null);
    try {
      const response = await request();
      const firebaseNote = response.data?.firebase && !response.data.firebase.synced && response.data.firebase.reason
        ? ` (Firebase not updated: ${response.data.firebase.reason})`
        : "";
      setMessage({ type: "success", text: `${label} done.${firebaseNote}` });
      addLog?.(`${label}.`, "success");
      await load();
    } catch (error) {
      const text = error.response?.data?.error || error.message;
      setMessage({ type: "error", text });
      addLog?.(`${label} failed: ${text}`, "error");
      setLoading(false);
    }
  };

  const setStatus = (user, status) => act(`${status === "ACTIVE" ? "Activated" : status === "DECLINED" ? "Declined" : "Deactivated"} ${user.email}`,
    () => axios.post(`/api/admin/users/${user.id}/status`, { status }));
  const setRole = (user, role) => act(`Set ${user.email} as ${role}`, () => axios.post(`/api/admin/users/${user.id}/role`, { role }));
  const setDevice = (user, device, status) => act(`${status === "APPROVED" ? "Approved" : "Revoked"} device "${device.label || device.deviceId.slice(0, 8)}" for ${user.email}`,
    () => axios.post(`/api/admin/users/${user.id}/devices/${encodeURIComponent(device.deviceId)}`, { status }));

  const pendingDevices = users.reduce((count, user) => count + user.devices.filter((device) => device.status === "PENDING").length, 0);
  const visible = users.filter((user) => filter === "ALL"
    || (filter === "PENDING_DEVICES" ? user.devices.some((device) => device.status === "PENDING") : user.status === filter));

  return (
    <>
      <div className="page-heading">
        <h1>Admin</h1>
        <p>Approve, decline, activate or deactivate users and their devices. Changes take effect immediately and end the user's active sessions.</p>
      </div>
      <section className="panel-card">
        <div className="button-row">
          {["ALL", "PENDING", "ACTIVE", "DEACTIVATED", "DECLINED", "PENDING_DEVICES"].map((value) => (
            <button key={value} className={filter === value ? "" : "outline-button"} onClick={() => setFilter(value)}>
              {value === "PENDING_DEVICES" ? `Pending devices (${pendingDevices})` : `${value[0]}${value.slice(1).toLowerCase()} (${value === "ALL" ? users.length : users.filter((user) => user.status === value).length})`}
            </button>
          ))}
          <button className="outline-button" onClick={load} disabled={loading}>Refresh</button>
        </div>
        {message && <p className={message.type === "success" ? "status-ok" : "status-fail"}>{message.text}</p>}
      </section>
      {visible.map((user) => (
        <section className="panel-card" key={user.id}>
          <h2>{user.email} {user.email === currentEmail && <small>(you)</small>}</h2>
          <p>
            Status: <strong className={STATUS_CLASS[user.status]}>{user.status}</strong> · Role: <strong>{user.role}</strong> ·
            Last login: {formatDate(user.lastLoginAt)} {user.lastLoginIp && `from ${user.lastLoginIp}`}
            {user.statusChangedBy && ` · Changed by ${user.statusChangedBy} on ${formatDate(user.statusChangedAt)}`}
          </p>
          <div className="button-row">
            {user.status !== "ACTIVE" && <button onClick={() => setStatus(user, "ACTIVE")} disabled={loading}>{user.status === "PENDING" ? "Approve" : "Activate"}</button>}
            {user.status === "PENDING" && <button className="outline-button" onClick={() => setStatus(user, "DECLINED")} disabled={loading}>Decline</button>}
            {user.status === "ACTIVE" && user.email !== currentEmail && <button className="outline-button" onClick={() => setStatus(user, "DEACTIVATED")} disabled={loading}>Deactivate</button>}
            {user.email !== currentEmail && (user.role === "ADMIN"
              ? <button className="outline-button" onClick={() => setRole(user, "USER")} disabled={loading}>Remove admin</button>
              : <button className="outline-button" onClick={() => setRole(user, "ADMIN")} disabled={loading}>Make admin</button>)}
          </div>
          <h3>Devices</h3>
          {user.devices.length === 0 ? <p className="helper-text">No device has signed in yet.</p> : (
            <table className="data-table">
              <thead><tr><th>Device</th><th>Status</th><th>First seen</th><th>Last seen</th><th>Last IP</th><th /></tr></thead>
              <tbody>
                {user.devices.map((device) => (
                  <tr key={device.deviceId}>
                    <td>{device.label || "Unknown"}<br /><small>{device.deviceId.slice(0, 12)}…</small></td>
                    <td>{device.status}</td>
                    <td>{formatDate(device.firstSeenAt)}</td>
                    <td>{formatDate(device.lastSeenAt)}</td>
                    <td>{device.lastSeenIp || "-"}</td>
                    <td>
                      {device.status !== "APPROVED" && <button onClick={() => setDevice(user, device, "APPROVED")} disabled={loading}>Approve</button>}
                      {device.status !== "REVOKED" && <button className="outline-button" onClick={() => setDevice(user, device, "REVOKED")} disabled={loading}>Revoke</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
      {!visible.length && !loading && <section className="panel-card"><p className="helper-text">No users match this filter.</p></section>}
    </>
  );
}
