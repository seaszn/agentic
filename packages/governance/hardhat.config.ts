import type { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import "@openzeppelin/hardhat-upgrades";
import "hardhat-gas-reporter";

export default {
    solidity: {
        compilers: [
            {
                version: "0.8.27",
                settings: {
                    evmVersion: 'cancun',
                    viaIR: true,
                    optimizer: {
                        enabled: true,
                        runs: 200
                    },
                },
            },
            {
                version: "0.8.4",
                settings: {
                    evmVersion: 'shanghai',
                    optimizer: {
                        enabled: true,
                        runs: 200
                    },
                },
            },
        ],
    },
    paths: {
        cache: ".cache",
        artifacts: ".artifacts"
    },
    typechain: {
        outDir: ".types",
    },
    gasReporter: {
        L1: "ethereum",
        gasPrice: 20,
        currency: "USD",
        token: "ETH",
        tokenPrice: "3800.00",
        includeIntrinsicGas: true,
        excludeContracts: ["MockERC20"],
    },
} satisfies HardhatUserConfig