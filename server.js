require('dotenv').config();
const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const { Client, LocalAuth } = require('whatsapp-web.js'); // Importation de LocalAuth
const qrcode = require('qrcode-terminal');
const basicAuth = require('express-basic-auth');
const rateLimit = require('express-rate-limit');
const helmet = require('helmet');
const { body, validationResult } = require('express-validator');
const fs = require('fs'); // Pour vérifier si le dossier /data existe

const app = express();
const PORT = process.env.PORT || 3000;

// ===== SÉCURITÉ =====
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '10kb' }));

// ===== AUTHENTIFICATION ADMIN =====
app.use('/admin.html', basicAuth({
    users: { 'hbe_admin': process.env.ADMIN_PASSWORD || 'MonSuperMotDePasseComplexe2026!' },
    challenge: true,
    realm: 'Espace Reserve HBE'
}));

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 150 });
app.use('/api/', limiter);

// ===== BASE DE DONNÉES (Sur disque persistant en production) =====
// On vérifie si le dossier /data existe (sur Render) sinon on utilise le dossier local
const isProduction = process.env.NODE_ENV === 'production';
const dbDir = isProduction ? '/data' : './';
const dbPath = path.join(dbDir, 'hbe_database.db');

// Créer le dossier /data s'il n'existe pas (au cas où)
if (isProduction && !fs.existsSync('/data')) {
    try { fs.mkdirSync('/data'); } catch(e) { console.log("Dossier /data déjà existant"); }
}

const db = new sqlite3.Database(dbPath);
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT, description TEXT, image TEXT, category TEXT, status TEXT, date TEXT
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS visitors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT, phone TEXT, date TEXT
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS analytics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        page TEXT, date TEXT
    )`);
});

// ===== WHATSAPP (Session persistante sur disque) =====
const waClient = new Client({
    authStrategy: new LocalAuth({ 
        dataPath: isProduction ? '/data/.wwebjs_auth' : './.wwebjs_auth' 
    }),
    puppeteer: {
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--single-process']
    },
    webVersionCache: {
        type: 'remote',
        remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/2.2412.54.html',
    }
});

waClient.on('qr', (qr) => { 
    qrcode.generate(qr, { small: true }); 
    console.log('👉 SCANNEZ LE QR CODE WHATSAPP'); 
});
waClient.on('ready', () => { 
    console.log('✅ WhatsApp Prêt !'); 
});
waClient.initialize();

// ===== FICHIERS STATIQUES =====
app.use(express.static(path.join(__dirname, 'public')));

// ===== API PROJETS =====
app.get('/api/projects', (req, res) => {
    db.all("SELECT * FROM projects ORDER BY id DESC", [], (err, rows) => {
        if (err) {
            console.error("Erreur BDD:", err.message);
            return res.status(500).json({ error: "Erreur serveur" });
        }
        res.json(rows);
    });
});

app.post('/api/admin/projects', 
    body('title').trim().escape().isLength({ min: 3 }),
    body('description').trim().escape().isLength({ min: 5 }),
    (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
        const { title, description, image, category, status } = req.body;
        const date = new Date().toISOString();
        db.run(`INSERT INTO projects (title, description, image, category, status, date) VALUES (?, ?, ?, ?, ?, ?)`,
            [title, description, image, category, status, date],
            function(err) {
                if (err) return res.status(500).json({ error: "Erreur" });
                res.json({ success: true });
            }
        );
});

// ===== API VISITEURS =====
app.post('/api/visitors', 
    body('name').trim().escape().isLength({ min: 2 }),
    body('phone').trim().escape().isLength({ min: 8 }),
    (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
        const { name, phone } = req.body;
        const date = new Date().toISOString();
        db.run(`INSERT INTO visitors (name, phone, date) VALUES (?, ?, ?)`, [name, phone, date], function(err) {
            if (err) return res.status(500).json({ error: "Erreur" });
            if(waClient.info) {
                const message = `🔥 *Nouveau Contact !*\n👤 ${name}\n📞 ${phone}`;
                waClient.sendMessage('237699436202@c.us', message).catch(console.log);
            }
            res.json({ success: true });
        });
});

app.get('/api/admin/visitors', (req, res) => {
    db.all("SELECT * FROM visitors ORDER BY id DESC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: "Erreur" });
        res.json(rows);
    });
});

// ===== API TRACKING =====
app.post('/api/track-visit', (req, res) => { res.json({ success: true }); });
app.post('/api/track', (req, res) => {
    const { page } = req.body;
    const date = new Date().toISOString();
    db.run(`INSERT INTO analytics (page, date) VALUES (?, ?)`, [page, date]);
    res.json({ success: true });
});
app.get('/api/admin/stats', (req, res) => {
    db.get("SELECT COUNT(*) as total FROM analytics", [], (err, row) => {
        if (err) return res.status(500).json({ error: "Erreur" });
        res.json(row);
    });
});

// ===== LANCEMENT (Écoute sur 0.0.0.0 pour Render) =====
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Serveur actif sur le port ${PORT}`);
});