// Umumiy backend: Supabase (PostgreSQL + realtime).
// Bu yerdagi URL va anon kalit brauzer uchun ochiq (maxfiy emas).
// Service_role kalitini hech qachon bu faylga yozmang.
window.GARDEN_SUPABASE = {
  url: "https://vjekfdrqmadlevwzlfiu.supabase.co",
  anonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZqZWtmZHJxbWFkbGV2d3psZml1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc4ODAxODQsImV4cCI6MjExMzQ1NjE4NH0.sQ_TGvMbT-3qtBPqrh6hxoD9HsBY1LtvOUWG5xyU7ZI"
};

// Lokal Node server (server.js) bilan sinash uchun GARDEN_SUPABASE ni null qiling:
// window.GARDEN_SUPABASE = null;
// So‘ng backend manzilini yozing (bo‘sh = shu domen):
window.GARDEN_API = "";
