const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');

const moneroTs = require("monero-ts")

const WALLET_PATH = path.join(__dirname, 'xmr-wallet.json');
const SCANNER_PATH = path.join(__dirname, 'txScanner.js');

const networkType = moneroTs.MoneroNetworkType.MAINNET
const THRESH = 0.99;
const UPDATE_FREQUENCY = 1000*60;

const GHEKKO_KEY = 'CG-Rq5BsqdRttcuU6u2uV36oH21';

const lookback = 5; // 10 minutes

// Coin Ghekko
async function get_rate(currency) {
    const url = `https://api.coingecko.com/api/v3/simple/price?ids=monero&vs_currencies=${currency}&x_cg_demo_api_key=${GHEKKO_KEY}`;
    const res = await fetch(url);
    const data = await res.json();
    return data.monero[currency];
}

//________________________________
// HELPERS
//________________________________
function sf4(n){
    return Number(Number(n).toPrecision(4));
}

function getEndTime(mins){
    return new Date(Date.now() + mins * 60 * 1000);
}

//________________________________
// WALLET
//________________________________

class Wallet{
    constructor(){
        this.config = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
        // {key: IVK, address: a0, connection: list}

        this.latestId = this.config.subAddressId + 1;
        this.seenHashs = new Set();
      
        this.init_connections();
        this.init_wallet();
    }

    init_connections(){
        this.connectionManager = new moneroTs.MoneroConnectionManager();
        for (const {uri, priority} of this.config.connections){
            this.connectionManager.addConnection({uri, priority});
        }
    }

    async init_wallet(){
        this.wallet = await moneroTs.createWalletFull({
            networkType,
            primaryAddress: this.config.address,
            privateViewKey: this.config.key
        });
    }

    clear(){
        this.seenHashs.clear();
    }

    async backup(){
        this.config.subAddressId = this.latestId;
        await fs.promises.writeFile(WALLET_PATH, JSON.stringify(this.config, null, 2));
    }

    async get_daemon(){
        await this.connectionManager.checkConnections();
        
        const best = await this.connectionManager.getBestAvailableConnection();
        if(!best) throw new Error('No available Monerod');

        const uri = best.getUri();

        if(!this.daemon || this.uri !== uri){
            this.uri = uri;
            this.daemon = await moneroTs.connectToDaemonRpc(uri);
            await this.wallet.setDaemonConnection(uri);
        }
    }

    async getBlockHeight(){
        this.height = await this.daemon.getHeight() - 1;
    }

    async getAddress(i){
        return await this.wallet.getAddress(0, i);
    }

    async scanRecent(){
        await this.get_daemon();
        await this.getBlockHeight();

        const heights = Array.from(
            {length: lookback}, 
            (_,i) => 1 + i + this.height - lookback
        )

        const blocks = await Promise.all(
            heights.map(h => this.daemon.getBlockByHeight(h))
        );

        const hashs = new Set();
        for (const block of blocks){
            for (const hash of block.getTxHashes()) {
                if (!this.seenHashs.has(hash)) hashs.add(hash);
            }
        }

        if(hashs.size === 0) return [];

        await this.wallet.scanTxs([...hashs]);      

        for(const hash of hashs) this.seenHashs.add(hash);
    }

    async get_balance(i){
        return await this.wallet.getBalance(0, i);
    }
}

//________________________________
// INVOICES
//________________________________

class Invoices{
    constructor(){
        this.invoices = {}; // id: {endTime, address, ammount, paid, status}

        this.currency = 'gbp';
        this.wallet = new Wallet();

        setInterval(() => {
            this.update().catch(err => console.warn("update failed:", err));
        }, UPDATE_FREQUENCY);
    }

    async update(){
        if(Object.values(this.invoices).length == 0){
            this.wallet.clear();
            return;
        }
        
        this.wallet.backup();

        const now = Date.now();

        await this.wallet.scanRecent();       

        for (const [id, invoice] of Object.entries(this.invoices)){
            if(invoice.status == 'Paid') {
                if(invoice.endTime < now) delete this.invoices[id]
                continue;
            }

            const income = await this.wallet.get_balance(id);

            if(income == 0){
                if (invoice.endTime < now) delete this.invoices[id];
            } else if (income > invoice.ammount * THRESH){
                invoice.status = 'Paid';
                invoice.endTime = getEndTime(5);
            }
            else {
                invoice.status = `Paid ${sf4(income)} of ${sf4(invoice.ammount)} xmr`;
            }
        }
    }

    checkStatus(id){
        const invoice = this.invoices[id];
        if (!invoice) return 'Expired';
        return invoice.status;
    }

    async addInvoice(fiat_ammount){
        await this.wallet.scanRecent(); // Check connection
        const endTime = getEndTime(70);

        const id = this.wallet.latestId++;

        const address = await this.wallet.getAddress(id);

        const ammount = sf4(await this.monero_value(fiat_ammount));

        const invoice = {endTime, address, ammount, status: 'Unpaid'};
        this.invoices[id] = invoice;

        return {id, address, ammount}
    }

    async monero_value(fiat_value){
        const rate = await get_rate(this.currency);
        return fiat_value / rate
    }
}

const invoices = new Invoices();

module.exports = {
    addInvoice: (fiat_ammount) => invoices.addInvoice(fiat_ammount),
    checkStatus: (id) => invoices.checkStatus(id)
}