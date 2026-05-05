const http = require('http');

function makeRequest(options, postData) {
  return new Promise((resolve, reject) => {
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

    req.on('error', reject);

    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

async function runE2ETest() {
  const driverId = '11111111-1111-1111-1111-111111111111';

  console.log('0. Resetting driver availability...');
  const resetData = JSON.stringify({ available: true });
  await makeRequest({
    hostname: 'localhost',
    port: 3000,
    path: `/drivers/${driverId}/availability`,
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(resetData) },
  }, resetData);
  console.log('   Driver marked available again.\n');

  console.log('1. Requesting a new ride...');
  
  const createData = JSON.stringify({ riderId: "user123", lat: 12.9716, lng: 77.5946 });
  const createRes = await makeRequest({
    hostname: 'localhost',
    port: 3000,
    path: '/rides',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(createData) }
  }, createData);

  if (createRes.status !== 201) {
    console.error('Failed to create ride:', createRes);
    return;
  }

  const rideId = createRes.data.id;
  console.log(`Ride created successfully! Generated ID: ${rideId}`);

  console.log('\n2. Accepting the ride as the mock driver immediately...');
  
  const acceptData = JSON.stringify({ driverId: "11111111-1111-1111-1111-111111111111" });
  const acceptRes = await makeRequest({
    hostname: 'localhost',
    port: 3000,
    path: `/rides/${rideId}/accept`,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(acceptData) }
  }, acceptData);

  if (acceptRes.status === 200 || acceptRes.status === 201) {
    console.log('Ride accepted successfully!');
    console.log('Response:', acceptRes.data);
  } else {
    console.error('Failed to accept ride:', acceptRes);
  }
}

runE2ETest().catch(console.error);
