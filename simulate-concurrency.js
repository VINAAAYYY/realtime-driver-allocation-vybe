const http = require('http');
const { Client } = require('pg');
const Redis = require('ioredis');

const DRIVER_IDS = [
  '11111111-1111-1111-1111-111111111111',
  '22222222-2222-2222-2222-222222222222',
  '33333333-3333-3333-3333-333333333333',
  '44444444-4444-4444-4444-444444444444',
  '55555555-5555-5555-5555-555555555555',
];

const RIDER_LAT = 12.9716;
const RIDER_LNG = 77.5946;

function makeRequest(options, postData) {
  return new Promise((resolve) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data) });
        } catch (e) {
          resolve({ status: res.statusCode, data });
        }
      });
    });
    req.on('error', (err) => resolve({ status: 500, error: err.message }));
    if (postData) req.write(postData);
    req.end();
  });
}

async function seedDrivers() {
  const pgClient = new Client({
    connectionString: 'postgres://postgres:postgres@127.0.0.1:5439/allocation',
  });
  await pgClient.connect();

  const redis = new Redis({ host: '127.0.0.1', port: 6379 });

  for (let i = 0; i < DRIVER_IDS.length; i++) {
    const id = DRIVER_IDS[i];
    const lat = RIDER_LAT + (i * 0.001);
    const lng = RIDER_LNG + (i * 0.001);

    await pgClient.query(
      `INSERT INTO drivers (id, name, "isAvailable", latitude, longitude)
       VALUES ($1, $2, true, $3, $4)
       ON CONFLICT (id) DO UPDATE SET "isAvailable" = true, latitude = $3, longitude = $4`,
      [id, `Driver-${i + 1}`, lat, lng]
    );

    await redis.geoadd('drivers:locations', lng, lat, id);
  }

  await pgClient.end();
  redis.disconnect();
}

async function simulateConcurrency() {
  console.log('=== CONCURRENCY SIMULATION ===\n');

  console.log('1️⃣  Seeding 5 test drivers into DB + Redis GEO...');
  await seedDrivers();
  console.log('   ✅ All 5 drivers created and marked available\n');

  console.log('2️⃣  Requesting a new ride...');
  const createData = JSON.stringify({ riderId: 'rider-999', lat: RIDER_LAT, lng: RIDER_LNG });
  const createRes = await makeRequest({
    hostname: 'localhost',
    port: 3000,
    path: '/rides',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(createData) },
  }, createData);

  if (createRes.status !== 201) {
    console.error('   ❌ Failed to create ride:', createRes);
    return;
  }

  const rideId = createRes.data.id;
  console.log(`   ✅ Ride created: ${rideId}`);
  console.log(`   Status: ${createRes.data.status}\n`);

  console.log('3️⃣  Firing 5 concurrent accept requests (all drivers at once)...\n');

  const promises = DRIVER_IDS.map((driverId, index) => {
    const acceptData = JSON.stringify({ driverId });
    return makeRequest({
      hostname: 'localhost',
      port: 3000,
      path: `/rides/${rideId}/accept`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(acceptData) },
    }, acceptData).then((res) => ({ driverId, index: index + 1, ...res }));
  });

  const results = await Promise.all(promises);

  console.log('📊 RESULTS:\n');

  let winners = 0;
  let conflicts = 0;
  let forbidden = 0;

  for (const res of results) {
    const short = res.driverId.slice(0, 8);
    if (res.status === 200 || res.status === 201) {
      console.log(`   ✅ Driver ${short}... → ASSIGNED (won the lock)`);
      winners++;
    } else if (res.status === 409) {
      console.log(`   🔒 Driver ${short}... → CONFLICT (Lua lock blocked — ride already taken)`);
      conflicts++;
    } else if (res.status === 403) {
      console.log(`   ⛔ Driver ${short}... → FORBIDDEN (not in notified set)`);
      forbidden++;
    } else {
      console.log(`   ⚠️  Driver ${short}... → ${res.status}: ${JSON.stringify(res.data)}`);
    }
  }

  console.log('\n--- SUMMARY ---');
  console.log(`   Winners:    ${winners}`);
  console.log(`   Conflicts:  ${conflicts}`);
  console.log(`   Forbidden:  ${forbidden}`);

  if (winners === 1) {
    console.log('\n🎉 PASS: Exactly ONE driver assigned. Concurrency handled correctly!');
  } else if (winners === 0) {
    console.log('\n⚠️  No winners. Drivers may not have been in the notified set.');
  } else {
    console.log('\n🚨 FAIL: Multiple drivers assigned. Race condition detected!');
  }

  console.log('\n4️⃣  Verifying final ride state...');
  const getRes = await makeRequest({
    hostname: 'localhost',
    port: 3000,
    path: `/rides/${rideId}`,
    method: 'GET',
  });
  console.log('   ', JSON.stringify(getRes.data, null, 2));
}

simulateConcurrency().catch(console.error);
