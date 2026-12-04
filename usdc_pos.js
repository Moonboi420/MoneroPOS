// Welcome to javascript
const path = require('path');
const fs = require('fs');

const { HDKey } = require('viem/accounts');
const { publicKeyToAddress } = require('viem/utils');
const { bytesToHex, createPublicClient, http, erc20Abi } = require('viem');
const { mainnet } = require('viem/chains');
const { secp256k1 } = require('@noble/curves/secp256k1.js');

const WALLET_PATH = path.join(__dirname, 'eth-wallet.json');
const USDC_ADDRESS = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const DECIMALS = 6;
const THRESH = 0.99;

const GHEKKO_KEY = 'CG-Rq5BsqdRttcuU6u2uV36oH21';

const publicClient = createPublicClient({
  chain: mainnet,
  transport: http()
});

function getAddress(xpub, n){
    const hdKey = HDKey.fromExtendedKey(xpub);
    const childKey = hdKey.deriveChild(0).deriveChild(n);

    // uncompress hex
    const compressedHex = bytesToHex(childKey.publicKey).slice(2);
    const point = secp256k1.Point.fromHex(compressedHex);
    const uncompressedHex = bytesToHex(point.toBytes(false));

    return publicKeyToAddress(uncompressedHex);
}

async function getUsdcBalance(address) {
  const balance = await publicClient.readContract({
    address: USDC_ADDRESS,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [address]
  });

  return Number(balance) / 10 ** DECIMALS;
}

function sf4(n){
    return Number(Number(n).toPrecision(4));
}

function getEndTime(mins){
    return new Date(Date.now() + mins * 60 * 1000);
}

async function get_rate(currency) {
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=usd-coin&vs_currencies=${currency}&x_cg_demo_api_key=${GHEKKO_KEY}`;
    const res = await fetch(url);
    const data = await res.json();
    return data['usd-coin'][currency];
}

class Invoices{
    constructor(){
        this.invoices = {}; // id: {address_n, endTime, address, ammount, startBalance, status}
        this.latestId = 0;
        this.currency = 'gbp';

        const wallet = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
        this.xpub = wallet.xpub;

        setInterval(() => {
            this.update().catch(err => console.warn("update failed:", err));
        }, 1000*60*2);
    }
    get next_address_n(){
        const in_use = Object.values(this.invoices).map(i => i.address_n);
        if (in_use.length == 0) return 0;
        return Math.max(...in_use) + 1;
    }
    async update(){
        if(Object.values(this.invoices).length == 0) return;

        const now = Date.now();

        for (const [id, invoice] of Object.entries(this.invoices)){
            if (invoice.endTime < now) {
                delete this.invoices[id];
                continue
            }
            if(invoice.status == 'Paid') {
                continue;
            }

            const newBalance = await getUsdcBalance(invoice.address);
            const paid = newBalance - invoice.startBalance;

            if (paid > invoice.ammount * THRESH){
                invoice.status = 'Paid';
                invoice.endTime = getEndTime(5);
            }
            else if (paid > 0.01){
                invoice.status = `Paid ${sf4(paid)} of ${sf4(invoice.ammount)} usdc`;
            }
        }
    }
    checkStatus(id){
        const invoice = this.invoices[id];
        if (!invoice) return 'Expired';
        return invoice.status;
    }
    async addInvoice(fiat_ammount){
        const endTime = getEndTime(70);

        const id = this.latestId++;
        const address_n = this.next_address_n;

        const address = getAddress(this.xpub, address_n);
        const startBalance = await getUsdcBalance(address);

        const ammount = sf4(await this.dollar_value(fiat_ammount));

        const invoice = {address_n, endTime, address, ammount, startBalance, status: 'Unpaid'};
        this.invoices[id] = invoice;
        return {id, address, ammount}
    }

    async dollar_value(fiat_value){
        const rate = await get_rate(this.currency);
        return fiat_value / rate
    }
}

const invoices = new Invoices();

module.exports = {
    addInvoice: (fiat_ammount) => invoices.addInvoice(fiat_ammount),
    checkStatus: (id) => invoices.checkStatus(id)
}