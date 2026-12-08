# AgriLink WhatsApp Bot (Agri Mitra) v2.0

## Multi-Actor Role-Based Architecture
This upgraded version implements the exact role-selection flow requested:
1. **Activation Trigger**: `AGRI MITRA`
2. **First Welcome & Role Selection**:
   - `1️⃣ Farmer 👨‍🌾`
   - `2️⃣ Delivery Partner 🛵`
   - `3️⃣ Customer 🛒`
3. **Role Persistence**: Remembers user role across turns for 30 minutes.
4. **Dedicated Menus**:
   - **Farmer Menu (1-8)**: Registration, Crop Listings, Harvest Declaration, APMC Mandi Rates, 68% Payout Breakdown, Collection Schedule, UPI Status, Gemini Agricultural Advisory.
   - **Delivery Partner Menu (1-8)**: Onboarding, Vehicle Details, Available Delivery Tasks, Accept/Reject Task, Route & Navigation, Hub Pickup Confirmation, OTP Customer Handover, 14% Logistics Earnings.
   - **Customer Menu (1-8)**: Fresh Produce Catalog, Search Produce, Add to Cart, Place Order, Live Tracking (OTP 4829), Farm Traceability Passport, Order History, Quality Complaints/Disputes.
5. **Backend-Safe Architecture**: Gracefully collects data and simulates backend responses without claiming false database or payment completion.
6. **Gemini AI & Multimodal Voice Notes**: Context-aware advisory based on user role and audio voice note transcription.
7. **Global Navigation Commands**:
   - `MENU`: Returns to the current role's main menu.
   - `CHANGE ROLE` / `SWITCH ROLE`: Switches to the role selection screen.
   - `BACK`: Returns to the previous step.
   - `EXIT`: Ends the session gracefully.

---

## Deployment to AWS EC2

### 1. Copy the updated file to EC2
From PowerShell on your Windows machine:
```powershell
# Get your EC2 Public IP
$PUBLIC_IP = aws ec2 describe-instances --instance-ids i-0c094b74f59b78298 --region ap-south-1 --query "Reservations[0].Instances[0].PublicIpAddress" --output text

# Copy index.js to EC2 using SCP
scp -i "C:\Users\himch\agrilink-key.pem" "C:\Users\himch\Documents\Downloads\SAD Project\whatsapp\index.js" ubuntu@${PUBLIC_IP}:~/AgriLink-Local-WhatsApp/whatsapp/index.js
```

### 2. Connect to EC2 and Run
```powershell
& "C:\Windows\System32\OpenSSH\ssh.exe" -i "C:\Users\himch\agrilink-key.pem" ubuntu@$PUBLIC_IP
```

Inside Ubuntu:
```bash
cd ~/AgriLink-Local-WhatsApp
node whatsapp/index.js
```

### 3. Run in the Background (PM2)
To keep the bot running even after closing your terminal:
```bash
sudo npm install -g pm2
pm2 start whatsapp/index.js --name "agrilink-bot"
pm2 save
pm2 startup
```
