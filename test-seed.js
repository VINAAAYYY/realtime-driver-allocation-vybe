const { Client } = require('pg');
const Redis = require('ioredis');

async function setupTestData() {
  // 1. Connect to DB and insert a driver
  const client = new Client({
    connectionString: 'postgres://postgres:postgres@127.0.0.1:5439/allocation'
  });
  await client.connect();

  console.log('✅ Connected to PostgreSQL');

  const driverId = '11111111-1111-1111-1111-111111111111';
  
  await client.query(`
    INSERT INTO drivers (id, name, "isAvailable", latitude, longitude) 
    VALUES ($1, 'Test Driver', true, 12.9716, 77.5946)
    ON CONFLICT DO NOTHING
  `, [driverId]);

  console.log('✅ Created mock driver in database');

  // 2. Connect to Redis and update driver location
  const redis = new Redis({ host: '127.0.0.1', port: 6379 });
  
  await redis.geoadd('drivers:locations', 77.5946, 12.9716, driverId);
  console.log('✅ Added driver location to Redis GEO');

  await client.end();
  redis.disconnect();

  console.log('\\nReady for testing! Now open a new terminal and run:');
  console.log('curl -X POST http://localhost:3000/rides \\\\');
  console.log('  -H "Content-Type: application/json" \\\\');
  console.log('  -d \'{"riderId": "user123", "lat": 12.9716, "lng": 77.5946}\'');
}

setupTestData().catch(console.error);
