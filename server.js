require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const multer = require('multer');
const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');

// Constants
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const PLANT_ID_API_KEY = process.env.PLANT_ID_API_KEY;
const PLANT_ID_API_URL = process.env.PLANT_ID_API_URL;
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;

// Email configuration
const transporter = nodemailer.createTransport({
    service: 'Gmail',
    auth: {
        user: 'kalai.techx@gmail.com',
        pass: process.env.EMAIL_PASSWORD?.trim()
    },
    tls: {
        rejectUnauthorized: false
    },
    debug: true,
    logger: true
});

// Verify email configuration
transporter.verify((error, success) => {
    if (error) {
        console.error('❌ Email configuration error:', error);
    } else {
        console.log('✅ Email server is ready to send messages');
    }
});

// Plant disease detection function
async function identifyPlantDisease(imageBuffer) {
    try {
        console.log('Converting image to base64...');
        if (!imageBuffer || imageBuffer.length === 0) {
            throw new Error('Invalid image buffer received');
        }
        const base64Image = imageBuffer.toString('base64');
        
        console.log('Preparing API requests...');
        
        // Plant.id API request
        const plantIdUrl = 'https://api.plant.id/v3/health_assessment';
        console.log('Using Plant.ID API URL:', plantIdUrl);
        
        // DeepSeek API setup for additional analysis
        const deepseek = require('deepseek-api');
        deepseek.api_key = DEEPSEEK_API_KEY;
        console.log('DeepSeek API configured');

        if (!PLANT_ID_API_KEY) {
            throw new Error('Plant.ID API key is not configured');
        }
        
        // Log API request details
        console.log('API Key length:', PLANT_ID_API_KEY?.length);
        console.log('Image buffer size:', imageBuffer.length);
        console.log('Base64 image length:', base64Image.length);

        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: {
                'Api-Key': PLANT_ID_API_KEY?.trim(),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                images: [base64Image],
                details: ["description", "cause", "classification", "common_names", "treatment", "similar_images"],
                language: "en",
                disease_details: ["cause", "classification", "treatment", "common_names"]
            })
        });

        console.log('Received response from Plant.id API:', response.status);

        if (!response.ok) {
            let errorMessage;
            try {
                const errorBody = await response.json();
                console.error('Plant.id API Error Response:', JSON.stringify(errorBody, null, 2));
                console.error('Response Status:', response.status);
                console.error('Response Headers:', Object.fromEntries([...response.headers]));
                errorMessage = errorBody.message || 'Unknown API error';
            } catch {
                errorMessage = await response.text();
                console.error('Plant.id API Raw Error:', errorMessage);
            }
            
            if (response.status === 400) {
                throw new Error('Invalid image or API request format: ' + errorMessage);
            } else if (response.status === 401) {
                console.error('Plant.id API authentication failed. Please check your API key.');
                throw new Error('Service configuration error');
            } else if (response.status === 429) {
                throw new Error('API rate limit exceeded. Please try again in a few minutes.');
            } else {
                throw new Error(`API request failed (${response.status}): ${errorMessage}`);
            }
        }

        const plantIdResult = await response.json();
        console.log('Successfully parsed Plant.ID API response');
        
        // Get DeepSeek analysis
        const deepseekAnalysis = await deepseek.analyze({
            image: base64Image,
            models: ['plant-disease-detection']
        });
        console.log('Successfully received DeepSeek analysis');

        if (!plantIdResult.health_assessment) {
            throw new Error('No health assessment data in Plant.ID response');
        }

        if (!plantIdResult.health_assessment.diseases || plantIdResult.health_assessment.diseases.length === 0) {
            throw new Error('No diseases detected in the image. Please ensure the image clearly shows any affected plant parts.');
        }

        // Sort diseases by probability
        plantIdResult.health_assessment.diseases.sort((a, b) => b.probability - a.probability);
        
        // Combine results from both APIs
        const combinedResult = {
            ...plantIdResult,
            deepseek_analysis: deepseekAnalysis
        };

        // Log disease detection confidence for monitoring
        console.log('Disease detection confidence:', {
            topDisease: result.health_assessment.diseases[0].name,
            confidence: (result.health_assessment.diseases[0].probability * 100).toFixed(2) + '%'
        });

        return result;
    } catch (error) {
        console.error('Plant.id API Error:', error);
        
        // Map internal errors to user-friendly messages
        if (error.message.includes('No diseases detected')) {
            throw new Error('No plant diseases detected. Please ensure the image clearly shows any affected plant parts.');
        } else if (error.message.includes('Service configuration')) {
            throw new Error('Service configuration error. Please try again later or contact support.');
        } else if (error.message.includes('rate limit')) {
            throw new Error('Service is temporarily busy. Please try again in a few minutes.');
        } else if (error.message.includes('Invalid image')) {
            throw new Error('The uploaded image could not be processed. Please try a different image.');
        } else {
            throw new Error('Unable to analyze the image at this time. Please try again later.');
        }
    }
}

// Helper Functions
function signToken(userId) {
    return jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: '7d' });
}

function generateOTP() {
    return Math.floor(100000 + Math.random() * 900000).toString();
}

// Store OTPs temporarily
const otpStore = new Map();

// Auth middleware
function authMiddleware(req, res, next) {
    try {
        // Allow OPTIONS requests to pass through for CORS
        if (req.method === 'OPTIONS') {
            return next();
        }

        const authHeader = req.headers.authorization || req.headers.Authorization;
        if (!authHeader) {
            console.log('Auth failed: No authorization header');
            return res.status(401).json({ 
                success: false, 
                message: 'Authorization header missing',
                details: 'Please include an Authorization header with your request'
            });
        }

        const parts = authHeader.split(' ');
        const token = parts.length === 2 ? parts[1] : parts[0];

        if (!token) {
            console.log('Auth failed: No token provided');
            return res.status(401).json({ 
                success: false, 
                message: 'No token provided',
                details: 'Token is required for authentication'
            });
        }

        try {
            const payload = jwt.verify(token, JWT_SECRET);
            req.user = { id: payload.id };
            return next();
        } catch (err) {
            console.log('Auth failed: Invalid token -', err.message);
            return res.status(401).json({ 
                success: false, 
                message: 'Invalid or expired token',
                details: err.message
            });
        }
    } catch (error) {
        console.error('Auth middleware error:', error);
        return res.status(500).json({ 
            success: false, 
            message: 'Authentication error',
            details: 'An error occurred during authentication'
        });
    }
}

// MongoDB Schemas
const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String, required: true },
    createdAt: { type: Date, default: Date.now }
});

userSchema.pre('save', async function(next) {
    if (!this.isModified('password')) return next();
    this.password = await bcrypt.hash(this.password, 10);
    next();
});

userSchema.methods.comparePassword = async function(candidatePassword) {
    return await bcrypt.compare(candidatePassword, this.password);
};

const User = mongoose.model('User', userSchema);

const imageSchema = new mongoose.Schema({
    filename: String,
    originalname: String,
    mimetype: String,
    size: Number,
    uploadDate: { type: Date, default: Date.now },
    diagnosis: String,
    treatment: Object,
    confidence: String,
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    saved: { type: Boolean, default: false },
    plantName: String,
    savedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
});

const UploadedImage = mongoose.model('UploadedImage', imageSchema);

// Express App Setup
const app = express();
const upload = multer({ storage: multer.memoryStorage() });

// Add request logging
app.use((req, res, next) => {
    console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
    next();
});

// CORS configuration
app.use(cors({
    origin: ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:5000', 'http://127.0.0.1:5000'],
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
}));

// Body parsing middleware with increased limits
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Serve static files
app.use(express.static("public", {
    setHeaders: (res, path) => {
        if (path.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
        }
    }
}));

// Add routes for user authentication
app.post('/api/login', async (req, res) => {
    try {
        console.log('Login attempt received for:', req.body.email);
        const { email, password } = req.body;

        // Input validation
        if (!email || !password) {
            console.log('Login failed: Missing email or password');
            return res.status(400).json({
                success: false,
                message: 'Email and password are required',
                details: !email ? 'Email is required' : 'Password is required'
            });
        }

        // Find user
        const user = await User.findOne({ email }).catch(err => {
            console.error('Database error during login:', err);
            throw new Error('Database error while finding user');
        });

        if (!user) {
            console.log('Login failed: User not found -', email);
            return res.status(401).json({
                success: false,
                message: 'Invalid email or password',
                details: 'No account found with this email'
            });
        }

        // Check password
        const isMatch = await user.comparePassword(password).catch(err => {
            console.error('Password comparison error:', err);
            throw new Error('Error comparing passwords');
        });

        if (!isMatch) {
            console.log('Login failed: Invalid password for user -', email);
            return res.status(401).json({
                success: false,
                message: 'Invalid email or password',
                details: 'Password is incorrect'
            });
        }

        // Generate token
        const token = signToken(user._id);
        console.log('Login successful for user:', email);
        
        res.json({
            success: true,
            token,
            user: {
                name: user.name,
                email: user.email
            }
        });
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({
            success: false,
            message: 'Unable to log in at this time',
            details: 'A server error occurred during login. Please try again later.',
            error: process.env.NODE_ENV === 'development' ? error.message : undefined
        });
    }
});

app.post('/api/register', async (req, res) => {
    try {
        console.log('Registration attempt:', req.body.email);
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({
                success: false,
                message: 'Name, email and password are required'
            });
        }

        const existingUser = await User.findOne({ email });
        if (existingUser) {
            return res.status(400).json({
                success: false,
                message: 'Email already registered'
            });
        }

        const user = new User({ name, email, password });
        await user.save();

        const token = signToken(user._id);
        res.status(201).json({
            success: true,
            token,
            user: {
                name: user.name,
                email: user.email
            }
        });
    } catch (error) {
        console.error('Registration error:', error);
        res.status(500).json({
            success: false,
            message: 'Server error during registration',
            error: error.message
        });
    }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        server: 'running',
        database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString()
    });
});

// Test endpoint
app.get('/api/test', (req, res) => {
    res.json({ message: 'Test endpoint working' });
});

// Test database endpoint
app.get('/api/test/db', async (req, res) => {
    try {
        const count = await User.countDocuments();
        res.json({ 
            message: 'Database connection working',
            userCount: count,
            dbState: mongoose.connection.readyState
        });
    } catch (error) {
        res.status(500).json({ 
            error: 'Database test failed',
            details: error.message
        });
    }
});

// Test email endpoint
app.get('/api/test/email', async (req, res) => {
    try {
        // Verify connection
        await transporter.verify();
        
        // Send test email
        const testResult = await transporter.sendMail({
            from: '"PlantCare Support" <kalai.techx@gmail.com>',
            to: "kalai.techx@gmail.com",
            subject: "Email Configuration Test",
            text: "If you receive this email, your email configuration is working correctly.",
            html: "<p>If you receive this email, your email configuration is working correctly.</p>"
        });

        res.json({
            success: true,
            message: 'Email test successful',
            messageId: testResult.messageId
        });
    } catch (error) {
        console.error('Email test failed:', error);
        res.status(500).json({
            success: false,
            error: 'Email test failed',
            details: error.message
        });
    }
});

// Error handling middleware
app.use((err, req, res, next) => {
    console.error('Express error:', err);
    res.status(500).json({
        success: false,
        message: 'Internal server error',
        error: process.env.NODE_ENV === 'development' ? err.message : 'An unexpected error occurred'
    });
});

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date(),
        mongoConnection: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
    });
});

// Error handler for database connection issues
mongoose.connection.on('error', (err) => {
    console.error('MongoDB connection error:', err);
});

mongoose.connection.on('disconnected', () => {
    console.log('MongoDB disconnected, attempting to reconnect...');
    setTimeout(() => {
        mongoose.connect(process.env.MONGO_URI, {
            useNewUrlParser: true,
            useUnifiedTopology: true,
            serverSelectionTimeoutMS: 5000
        });
    }, 5000);
});

// Routes
app.post('/api/analyze', authMiddleware, upload.single('plantPhoto'), async (req, res) => {
    try {
        console.log('Received upload request');
        console.log('Request headers:', req.headers);
        
        if (!req.file) {
            console.log('No file received in request');
            return res.status(400).json({ 
                success: false, 
                message: 'No image uploaded',
                details: 'Please select an image file'
            });
        }
        
        console.log('File details:', {
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            size: req.file.size,
            buffer: req.file.buffer ? 'Present' : 'Missing'
        });

        console.log('File received:', {
            filename: req.file.originalname,
            size: req.file.size,
            mimetype: req.file.mimetype
        });

        // Validate file type
        if (!req.file.mimetype.startsWith('image/')) {
            return res.status(400).json({
                success: false,
                message: 'Invalid file type',
                details: 'Please upload only image files (JPG, PNG)'
            });
        }

        // Validate file size (5MB limit)
        const maxSize = 5 * 1024 * 1024; // 5MB
        if (req.file.size > maxSize) {
            return res.status(400).json({
                success: false,
                message: 'File too large',
                details: 'Please upload an image smaller than 5MB'
            });
        }

        console.log('Sending image to Plant.id API for analysis...');
        // Get plant disease analysis from API
        const analysisResult = await identifyPlantDisease(req.file.buffer);
        console.log('Received analysis result from Plant.id API:', JSON.stringify(analysisResult, null, 2));

        if (!analysisResult || !analysisResult.health_assessment || !analysisResult.health_assessment.diseases || !analysisResult.health_assessment.diseases.length) {
            return res.status(400).json({
                success: false,
                message: 'Unable to detect any plant diseases',
                details: 'Please ensure the image clearly shows the affected plant parts'
            });
        }

        const disease = analysisResult.health_assessment.diseases[0];
        console.log('Detected disease:', disease.name);

        // Save analysis to database
        const imgDoc = await UploadedImage.create({
            filename: req.file.filename,
            originalname: req.file.originalname,
            mimetype: req.file.mimetype,
            size: req.file.size,
            diagnosis: disease.name,
            treatment: {
                steps: disease.treatment?.cultural || [],
                medicines: disease.treatment?.chemical || [],
                preventiveMeasures: disease.treatment?.prevention || []
            },
            confidence: (disease.probability * 100).toFixed(2) + '%',
            userId: req.user.id
        });

        res.json({
            success: true,
            diagnosis: {
                label: disease.name,
                description: disease.description,
                confidence: disease.probability.toFixed(2),
                treatment: imgDoc.treatment
            },
            imageId: imgDoc._id
        });
    } catch (err) {
        console.error('Analysis error:', err);
        
        // Determine appropriate error response
        if (err.message.includes('Invalid image')) {
            res.status(400).json({
                success: false,
                message: 'Unable to analyze image',
                details: 'Please make sure the image is clear and shows the plant disease symptoms clearly'
            });
        } else if (err.message.includes('API key')) {
            res.status(500).json({
                success: false,
                message: 'Service configuration error',
                details: 'Please contact support'
            });
        } else if (err.message.includes('rate limit')) {
            res.status(429).json({
                success: false,
                message: 'Service is busy',
                details: 'Please try again in a few minutes'
            });
        } else {
            res.status(500).json({ 
                success: false, 
                message: 'Error analyzing image', 
                details: 'An unexpected error occurred while analyzing the image. Please try again.'
            });
        }
    }
});

// Verify email configuration on startup
async function verifyEmailConfig() {
    try {
        // First, verify the transport
        await transporter.verify();
        console.log('✅ Email transport verified successfully');

        // Then try to send a test email to verify full functionality
        await transporter.sendMail({
            from: '"PlantCare System Test" <kalai.techx@gmail.com>',
            to: "kalai.techx@gmail.com",
            subject: "System Test Email",
            text: "This is a test email to verify the email system configuration.",
            priority: "high"
        });
        
        console.log('✅ Email test message sent successfully');
        return true;
    } catch (error) {
        console.error('❌ Email configuration error:', error);
        if (error.code === 'EAUTH') {
            console.error('Authentication failed. Please check your email password in .env file');
        } else if (error.code === 'ESOCKET') {
            console.error('Connection failed. This might be due to network issues or incorrect port/host configuration');
        }
        return false;
    }
}

// Email sending function with retries
async function sendOTPEmail(email, otp, maxRetries = 3) {
    let lastError;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const mailOptions = {
                from: '"PlantCare Support" <kalai.techx@gmail.com>',
                to: email,
                subject: 'Password Reset - PlantCare',
                html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                        <h2 style="color: #166534; text-align: center;">Password Reset Verification</h2>
                        <div style="background-color: #f0fdf4; padding: 20px; border-radius: 8px; margin: 20px 0;">
                            <p style="font-size: 16px;">Your verification code is:</p>
                            <h1 style="color: #166534; text-align: center; font-size: 32px; letter-spacing: 4px;">${otp}</h1>
                            <p style="font-size: 14px; color: #666;">This code will expire in 10 minutes.</p>
                        </div>
                    </div>
                `,
                priority: 'high'
            };

            const info = await transporter.sendMail(mailOptions);
            console.log(`✅ Email sent successfully on attempt ${attempt}:`, info.messageId);
            return true;
        } catch (error) {
            lastError = error;
            console.error(`❌ Email sending failed on attempt ${attempt}:`, error);
            
            if (attempt < maxRetries) {
                const delay = attempt * 1000; // Increasing delay between retries
                console.log(`Retrying in ${delay}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }
    }
    
    throw new Error(`Failed to send email after ${maxRetries} attempts: ${lastError.message}`);
}

// Forgot Password Route
app.post('/api/forgot-password', async (req, res) => {
    try {
        const { email } = req.body;
        const user = await User.findOne({ email });
        
        if (!user) {
            return res.status(404).json({
                success: false,
                message: "No account found with this email"
            });
        }

        const otp = generateOTP();
        otpStore.set(email, {
            otp,
            timestamp: Date.now(),
            attempts: 0
        });

        await sendOTPEmail(email, otp);

        // Delete OTP after 10 minutes
        setTimeout(() => {
            otpStore.delete(email);
        }, 10 * 60 * 1000);

        res.json({
            success: true,
            message: "Verification code sent to your email"
        });
    } catch (error) {
        console.error('Forgot password error:', error);
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// Verify OTP Route
app.post('/api/verify-otp', async (req, res) => {
    try {
        const { email, otp } = req.body;
        const otpData = otpStore.get(email);

        if (!otpData) {
            return res.status(400).json({
                success: false,
                message: "Verification code expired. Please request a new one."
            });
        }

        if (otpData.attempts >= 3) {
            otpStore.delete(email);
            return res.status(400).json({
                success: false,
                message: "Too many attempts. Please request a new code."
            });
        }

        if (otpData.otp !== otp) {
            otpData.attempts++;
            return res.status(400).json({
                success: false,
                message: "Invalid verification code"
            });
        }

        res.json({
            success: true,
            message: "Verification successful"
        });
    } catch (error) {
        console.error('OTP verification error:', error);
        res.status(500).json({
            success: false,
            message: "Error verifying code"
        });
    }
});

// Reset Password Route
app.post('/api/reset-password', async (req, res) => {
    try {
        const { email, password } = req.body;
        
        const otpData = otpStore.get(email);
        if (!otpData) {
            return res.status(400).json({
                success: false,
                message: "Verification expired. Please start over."
            });
        }

        const user = await User.findOne({ email });
        user.password = password;
        await user.save();

        otpStore.delete(email);

        res.json({
            success: true,
            message: "Password reset successfully"
        });
    } catch (error) {
        console.error('Password reset error:', error);
        res.status(500).json({
            success: false,
            message: "Error resetting password"
        });
    }
});

// Global error handling
process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
});

process.on('unhandledRejection', (error) => {
    console.error('Unhandled Rejection:', error);
});

// Start Server
async function startServer() {
    try {
        // Check required environment variables
        if (!process.env.MONGO_URI) {
            throw new Error('MONGO_URI is not defined in environment variables');
        }

        if (!process.env.EMAIL_PASSWORD) {
            throw new Error('EMAIL_PASSWORD is not defined in environment variables');
        }

        // Verify email configuration
        const emailConfigValid = await verifyEmailConfig();
        if (!emailConfigValid) {
            console.warn('⚠️ Email service may not work properly. Please check your email configuration.');
        }

        // Connect to MongoDB with retry logic
        // Helper to start an in-memory MongoDB when real MongoDB is unreachable
        async function startInMemoryMongo() {
            console.log('Starting in-memory MongoDB server (mongodb-memory-server)...');
            const mongod = await MongoMemoryServer.create({ instance: { dbName: 'plantdec' } });
            const uri = mongod.getUri();
            console.log('In-memory MongoDB started at:', uri);
            return { uri, mongod };
        }

        const connectWithRetry = async (retries = 5) => {
            try {
                const mongoURI = process.env.MONGO_URI || 'mongodb://localhost:27017/plantdec';
                console.log('Attempting to connect to MongoDB at:', mongoURI);

                await mongoose.connect(mongoURI, {
                    serverSelectionTimeoutMS: 10000,
                    socketTimeoutMS: 45000,
                    connectTimeoutMS: 10000,
                    heartbeatFrequencyMS: 2000,
                    maxPoolSize: 50,
                    minPoolSize: 5,
                    retryWrites: true
                });

                console.log('✅ MongoDB Connected Successfully');
                return { mongoServer: null };
            } catch (err) {
                console.error(`❌ MongoDB connection attempt failed. Retries left: ${retries - 1}`);
                console.error('Error details:', err && err.message ? err.message : err);

                if (retries > 0) {
                    console.log(`Retrying in 5 seconds...`);
                    await new Promise(resolve => setTimeout(resolve, 5000));
                    return await connectWithRetry(retries - 1);
                }

                // If all retries failed, fall back to in-memory MongoDB
                try {
                    const { uri, mongod } = await startInMemoryMongo();
                    await mongoose.connect(uri, {
                        serverSelectionTimeoutMS: 10000,
                        socketTimeoutMS: 45000,
                        connectTimeoutMS: 10000
                    });
                    console.log('✅ Connected to in-memory MongoDB');
                    return { mongoServer: mongod };
                } catch (memErr) {
                    console.error('Failed to start or connect to in-memory MongoDB:', memErr);
                    throw new Error('Failed to connect to any MongoDB instance');
                }
            }
        };

        await connectWithRetry();
        console.log('✅ MongoDB Connected Successfully');

        // Start Express server
        const PORT = process.env.PORT || 3000;
        const server = app.listen(PORT, () => {
            console.log(`🚀 Server running at http://localhost:${PORT}`);
        });

        // Handle server errors
        server.on('error', (error) => {
            console.error('Server error:', error);
        });

        // Graceful shutdown
        process.on('SIGTERM', () => {
            console.log('Received SIGTERM. Performing graceful shutdown...');
            server.close(() => {
                mongoose.connection.close(false, () => {
                    console.log('Server and MongoDB connection closed.');
                    process.exit(0);
                });
            });
        });

    } catch (error) {
        console.error('❌ Server startup error:', error);
        process.exit(1);
    }
}

startServer();