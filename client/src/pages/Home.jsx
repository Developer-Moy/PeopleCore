import { useEffect, useState } from "react";

const API_URL = import.meta.env.VITE_API_URL || "/api";

export default function Home() {
  const [health, setHealth] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetch(`${API_URL}/health`)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => setHealth(data))
      .catch((err) => setError(err.message));
  }, []);

  return (
    <main className="container">
      <h1>PeopleCore HRMS</h1>
      <p>DataPollex Human Resource Management System</p>
      <div className="status-box">
        {error ? (
          <span>API Status: Disconnected ({error})</span>
        ) : health ? (
          <span>
            API Status: {health.status} | Database: {health.database}
          </span>
        ) : (
          <span>Checking API status...</span>
        )}
      </div>
    </main>
  );
}
