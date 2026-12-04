const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const listingSchema = new Schema({
    title:{
        type:String,
        required:true,
    },
    description:String,
    // Keep the legacy names for older listings. Priced variants use flavourOptions.
    flavours: [String],
    flavourOptions: [{
        name: { type: String, trim: true },
        price: { type: Number, min: 0 },
    }],
    hasFlavours: Boolean,
    // A product stays delivery-only until the vendor enables pickup.
    storePickup: { type: Boolean, default: false },
    image:String,
    price:String,
    Nutrients:String,
});

const Listing = mongoose.model("Listing",listingSchema);
module.exports=Listing;
