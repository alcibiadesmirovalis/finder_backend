const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { insertUser } = require('./database'); // You must implement this!

const app = express();
const port = 3000;

app.use(cors());
app.use(bodyParser.json());

app.post('/register', async (req, res) => {
    const { email, username, password } = req.body;
  
    if (!email || !username || !password) {
      return res.status(400).json({ message: 'Missing fields' });
    }
  
    try {
      const user = await insertUser({
        email,
        username,
        password, // You should hash this
        location_lat: null,
        location_lng: null,
      });
  
      return res.status(201).json({ message: 'User registered successfully', user });
    } catch (err) {
      console.error(err);
      return res.status(500).json({ message: 'Internal server error' });
    }
  });
  
